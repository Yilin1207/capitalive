import "server-only";
import { createHash, ECDH, randomUUID } from "node:crypto";
import { generateVAPIDKeys, sendNotification, WebPushError, type PushSubscription, type VapidKeys } from "web-push";
import { drawingNamespace, drawingsDatabase } from "../chart-mcp/drawings";
import type { LevelRole } from "../chart-mcp/model";

export class SubscriptionInputError extends Error {}
class RetryablePushRejection extends Error {}
type Subscription = PushSubscription & { expirationTime: number | null };
type Notification = { title: string; body: string; tag: string; symbol: string; timeframe: string };
const deliveryWindowMs = 300_000;
const leaseMs = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validKey(value: unknown, bytes: number): value is string {
  if (typeof value !== "string" || value.length !== Math.ceil(bytes * 4 / 3)) return false;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === bytes && decoded.toString("base64url") === value;
}

export function parseSubscription(value: unknown): Subscription {
  const invalid = () => new SubscriptionInputError("Invalid push subscription.");
  if (!isRecord(value) || typeof value.endpoint !== "string" || value.endpoint.length > 4096 ||
      !isRecord(value.keys) || !validKey(value.keys.p256dh, 65) || !validKey(value.keys.auth, 16)) throw invalid();
  let url: URL;
  try {
    url = new URL(value.endpoint);
    const publicKey = Buffer.from(value.keys.p256dh, "base64url");
    if (publicKey[0] !== 4) throw invalid();
    ECDH.convertKey(publicKey, "prime256v1"); // Reject off-curve public keys before storing them.
  } catch { throw invalid(); }
  const host = url.hostname;
  const provider = host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com" ||
    host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com");
  if (!provider || url.protocol !== "https:" || url.port || url.username || url.password || url.hash || url.pathname === "/")
    throw invalid();
  const expiry = value.expirationTime ?? null;
  if (expiry !== null && (typeof expiry !== "number" || !Number.isSafeInteger(expiry) || expiry <= 0)) throw invalid();
  return { endpoint: url.href, keys: { p256dh: value.keys.p256dh, auth: value.keys.auth }, expirationTime: expiry };
}

type Database = Awaited<ReturnType<typeof drawingsDatabase>>;
const initialized = new WeakMap<Database, Promise<void>>();
async function database() {
  const db = await drawingsDatabase();
  let ready = initialized.get(db);
  if (!ready) {
    ready = (async () => {
      await db.query(`CREATE TABLE IF NOT EXISTS capital_price_alert_keys (
        namespace TEXT PRIMARY KEY, payload TEXT NOT NULL)`);
      await db.query(`CREATE TABLE IF NOT EXISTS capital_price_alert_devices (
        namespace TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, armed_ms BIGINT NOT NULL, expires_ms BIGINT,
        PRIMARY KEY(namespace, id))`);
      await db.query(`CREATE TABLE IF NOT EXISTS capital_price_alert_deliveries (
        namespace TEXT NOT NULL, device_id TEXT NOT NULL, drawing_id TEXT NOT NULL, role TEXT NOT NULL,
        lease_token TEXT NOT NULL, lease_until BIGINT NOT NULL, delivered INTEGER NOT NULL,
        PRIMARY KEY(namespace, device_id, drawing_id, role),
        FOREIGN KEY(namespace, device_id) REFERENCES capital_price_alert_devices(namespace, id) ON DELETE CASCADE,
        FOREIGN KEY(namespace, drawing_id) REFERENCES capital_claude_drawings(namespace, id) ON DELETE CASCADE)`);
    })().catch(error => { initialized.delete(db); throw error; });
    initialized.set(db, ready);
  }
  await ready;
  return db;
}

async function signingKeys(db: Database, ns: string): Promise<VapidKeys> {
  const select = "SELECT payload FROM capital_price_alert_keys WHERE namespace = $1";
  let rows = await db.query(select, [ns]);
  if (!rows.length) {
    // Concurrent cold starts must all read the pair that won the insert.
    await db.query(`INSERT INTO capital_price_alert_keys (namespace, payload) VALUES ($1,$2)
      ON CONFLICT(namespace) DO NOTHING`, [ns, JSON.stringify(generateVAPIDKeys())]);
    rows = await db.query(select, [ns]);
  }
  return JSON.parse(rows[0].payload);
}

export async function alertPublicKey(): Promise<string> {
  return (await signingKeys(await database(), drawingNamespace())).publicKey;
}

const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
const recipient = (sub: PushSubscription) => JSON.stringify({ endpoint: sub.endpoint, keys: sub.keys });

export async function registerDevice(sub: Subscription) {
  const now = Date.now();
  if (sub.expirationTime !== null && sub.expirationTime <= now)
    throw new SubscriptionInputError("Push subscription has expired.");
  const db = await database();
  await db.query(`INSERT INTO capital_price_alert_devices (namespace, id, payload, armed_ms, expires_ms)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT(namespace, id) DO UPDATE SET
    armed_ms = CASE WHEN capital_price_alert_devices.payload = excluded.payload AND
      (capital_price_alert_devices.expires_ms IS NULL OR capital_price_alert_devices.expires_ms > excluded.armed_ms)
      THEN capital_price_alert_devices.armed_ms ELSE excluded.armed_ms END,
    payload = excluded.payload, expires_ms = excluded.expires_ms`,
  [drawingNamespace(), digest(sub.endpoint), recipient(sub), now, sub.expirationTime]);
}

export async function unregisterDevice(sub: PushSubscription) {
  await (await database()).query(`DELETE FROM capital_price_alert_devices
    WHERE namespace = $1 AND id = $2 AND payload = $3`, [drawingNamespace(), digest(sub.endpoint), recipient(sub)]);
}

async function liveDevice(sub: PushSubscription) {
  const db = await database();
  const rows = await db.query(`SELECT payload FROM capital_price_alert_devices
    WHERE namespace = $1 AND id = $2 AND payload = $3 AND (expires_ms IS NULL OR expires_ms > $4)`,
  [drawingNamespace(), digest(sub.endpoint), recipient(sub), Date.now()]);
  return rows[0]?.payload;
}

export async function isSubscribed(sub: PushSubscription) { return Boolean(await liveDevice(sub)); }

export async function listAlertDevices(): Promise<{ id: string; armedMs: number }[]> {
  const db = await database();
  const ns = drawingNamespace(), now = Date.now();
  await db.query("DELETE FROM capital_price_alert_devices WHERE namespace = $1 AND expires_ms <= $2", [ns, now]);
  const rows = await db.query(`SELECT id AS payload, armed_ms FROM capital_price_alert_devices
    WHERE namespace = $1 AND (expires_ms IS NULL OR expires_ms > $2) ORDER BY id`, [ns, now]) as { payload: string; armed_ms: number | string }[];
  return rows.map(row => ({ id: row.payload, armedMs: Number(row.armed_ms) }));
}

async function send(db: Database, ns: string, payload: string, notification: Notification, keys: VapidKeys, topic: string, ttl: number) {
  const sub: PushSubscription = JSON.parse(payload);
  try {
    await sendNotification(sub, JSON.stringify(notification), {
      vapidDetails: { subject: "https://capitalive.vercel.app/", ...keys },
      TTL: ttl, topic, urgency: "high", timeout: 8_000,
    });
    return true;
  } catch (error) {
    if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
      await db.query("DELETE FROM capital_price_alert_devices WHERE namespace = $1 AND id = $2 AND payload = $3",
        [ns, digest(sub.endpoint), payload]);
      return false;
    }
    // Provider errors can contain the secret endpoint and response body.
    if (error instanceof WebPushError && (error.statusCode === 429 || error.statusCode === 503))
      throw new RetryablePushRejection("Push service temporarily rejected delivery.");
    throw new Error("Push service did not confirm delivery.");
  }
}

export async function sendTestAlert(sub: PushSubscription): Promise<boolean> {
  const db = await database();
  const ns = drawingNamespace();
  const keys = await signingKeys(db, ns);
  const payload = await liveDevice(sub);
  if (!payload) return false;
  return send(db, ns, payload, { title: "Capitalive", body: "Тестовое уведомление. Оповещения о цене включены.",
    tag: "capitalive-test", symbol: "NAS100", timeframe: "H1" }, keys, "capitalive-test", 60);
}

export async function dispatchTouch(deviceId: string, drawingId: string, role: LevelRole, notification: Notification,
  observedMs: number, observationStartMs = observedMs): Promise<void> {
  const deadline = observedMs + deliveryWindowMs;
  const now = Date.now();
  if (!Number.isSafeInteger(observedMs) || !Number.isSafeInteger(observationStartMs) ||
      observationStartMs > observedMs || observedMs > now || deadline < now) return;
  const db = await database(), ns = drawingNamespace();
  const lease = randomUUID();
  const claimed = await db.query(`INSERT INTO capital_price_alert_deliveries
    (namespace, device_id, drawing_id, role, lease_token, lease_until, delivered)
    SELECT d.namespace, d.id, g.id, $1, $2, $3, 0 FROM capital_price_alert_devices d
    JOIN capital_claude_drawings g ON g.namespace = d.namespace AND g.id = $4
    WHERE d.namespace = $5 AND d.id = $6 AND d.armed_ms <= $7 AND g.created_ms <= $8
    AND (d.expires_ms IS NULL OR d.expires_ms > $9)
    ON CONFLICT(namespace, device_id, drawing_id, role) DO UPDATE SET
      lease_token = excluded.lease_token, lease_until = excluded.lease_until
      WHERE capital_price_alert_deliveries.delivered = 0 AND capital_price_alert_deliveries.lease_until <= $10
    RETURNING lease_token AS payload`,
  [role, lease, now + leaseMs, drawingId, ns, deviceId, observationStartMs, observationStartMs, now, now]);
  if (!claimed.length) return;

  const scope = [ns, deviceId, drawingId, role, lease];
  const match = "namespace = $1 AND device_id = $2 AND drawing_id = $3 AND role = $4 AND lease_token = $5";
  const keys = await signingKeys(db, ns);
  const attemptingAt = Date.now();
  if (attemptingAt > deadline) return;
  // 0 is an unsubmitted lease, 2 is a committed send attempt, and 1 confirms provider acceptance.
  // Only 0 can be reclaimed on timeout. A crash or a lost response after this commit must never resend.
  const deviceMatch = "d.namespace = capital_price_alert_deliveries.namespace AND d.id = capital_price_alert_deliveries.device_id";
  const attempted = await db.query(`UPDATE capital_price_alert_deliveries SET delivered = 2 WHERE ${match}
    AND delivered = 0 AND lease_until > $6 AND EXISTS (
      SELECT 1 FROM capital_price_alert_devices d WHERE ${deviceMatch}
      AND (d.expires_ms IS NULL OR d.expires_ms > $7) AND d.armed_ms <= $8)
    RETURNING (SELECT d.payload FROM capital_price_alert_devices d WHERE ${deviceMatch}) AS payload`,
  [...scope, attemptingAt, attemptingAt, observationStartMs]);
  const ttl = Math.floor((deadline - Date.now()) / 1000);
  if (!attempted.length) return;
  const release = `DELETE FROM capital_price_alert_deliveries WHERE ${match}`;
  if (ttl < 0) {
    // The database round trip consumed the remaining TTL; no request has left this process.
    await db.query(release, scope);
    return;
  }
  const topic = digest(JSON.stringify([ns, drawingId, role])).slice(0, 32);
  let accepted;
  try {
    accepted = await send(db, ns, attempted[0].payload, notification, keys, topic, ttl);
  } catch (error) {
    if (error instanceof RetryablePushRejection) await db.query(release, scope);
    throw error;
  }
  await db.query(accepted ? `UPDATE capital_price_alert_deliveries SET delivered = 1 WHERE ${match}` : release, scope);
}
