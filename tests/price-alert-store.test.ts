import assert from "node:assert/strict";
import { createECDH, randomBytes, type ECDH } from "node:crypto";
import { EventEmitter } from "node:events";
import type { OutgoingHttpHeaders } from "node:http";
import https, { type RequestOptions } from "node:https";
import { Writable } from "node:stream";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { archiveDatabase, closeArchive } from "../lib/archive";
import { createDrawing, deleteDrawing, drawingNamespace } from "../lib/chart-mcp/drawings";
import {
  alertPublicKey, dispatchTouch, listAlertDevices, parseSubscription, registerDevice,
  isSubscribed, unregisterDevice, sendTestAlert,
} from "../lib/price-alerts/store";

async function fixture(t: TestContext, receiver = createECDH("prime256v1")) {
  const dir = await mkdtemp(join(tmpdir(), "capital-alert-store-"));
  const env = { ...process.env };
  delete process.env.DATABASE_URL;
  delete process.env.VERCEL;
  delete process.env.VERCEL_TARGET_ENV;
  delete process.env.VERCEL_ENV;
  delete process.env.RAILWAY_ENVIRONMENT_ID;
  process.env.ARCHIVE_SQLITE_PATH = join(dir, "alerts.sqlite");
  t.after(async () => {
    await closeArchive();
    process.env = env;
    await rm(dir, { recursive: true, force: true });
  });
  const key = receiver.generateKeys().toString("base64url");
  return { endpoint: "https://web.push.apple.com/Qfixture", expirationTime: null,
    keys: { p256dh: key, auth: randomBytes(16).toString("base64url") } };
}

// Intercept only the external network hop. The real library signs and encrypts each request.
function pushService(t: TestContext, responseCode: () => number | Promise<number> = () => 201) {
  type PushRequest = RequestOptions & { headers: OutgoingHttpHeaders };
  const sent: { options: PushRequest; body: Buffer }[] = [];
  t.mock.method(https, "request", (options: PushRequest, respond: (response: EventEmitter) => void) =>
    new Writable({
      write(chunk, _encoding, done) { sent.push({ options, body: chunk }); done(); },
      final(done) {
        Promise.resolve(responseCode()).then(statusCode => {
          const response = Object.assign(new EventEmitter(), { statusCode, headers: {} });
          respond(response);
          response.emit("data", "provider private detail");
          response.emit("end");
          done();
        }, done);
      },
    }));
  return sent;
}

const notice = { title: "A", body: "NAS100 bid 100", tag: "level-A", symbol: "NAS100", timeframe: "M1" };
async function newLevel() {
  const anchor = Math.floor(Date.now() / 1000) - 60;
  return createDrawing("level", { symbol: "NAS100", timeframe: "H1", start_time: anchor,
    price: 100, label: "A", role: "A", style: "solid" },
  { getLatestPrice: async () => 100, getCandleOpen: async () => anchor });
}

test("subscriptions validate the push service, curve point, auth secret and expiration", async t => {
  const sub = await fixture(t);
  for (const endpoint of [
    "https://fcm.googleapis.com/fcm/send/example", "https://updates.push.services.mozilla.com/wpush/v2/example",
    "https://wns2-test.notify.windows.com/w/?token=dummy", sub.endpoint,
  ]) assert.equal(parseSubscription({ ...sub, endpoint }).endpoint, endpoint);
  for (const endpoint of ["http://web.push.apple.com/Q", "https://127.0.0.1/Q", "https://fcm.googleapis.com.bad.invalid/Q",
    "https://user@web.push.apple.com/Q", "https://web.push.apple.com:8080/Q", "https://web.push.apple.com/Q#x"]) {
    assert.throws(() => parseSubscription({ ...sub, endpoint }));
  }
  for (const keys of [{ ...sub.keys, auth: "xx" }, { ...sub.keys, p256dh: Buffer.alloc(65, 4).toString("base64url") }])
    assert.throws(() => parseSubscription({ ...sub, keys }));
  assert.throws(() => parseSubscription({ ...sub, expirationTime: -1 }));
});

test("a deployment retains one VAPID pair and one original arm time across duplicate registrations and restarts", async t => {
  const sub = parseSubscription(await fixture(t));
  const [first, second] = await Promise.all([alertPublicKey(), alertPublicKey()]);
  assert.equal(first, second);
  assert.equal(Buffer.from(first, "base64url").length, 65);
  await Promise.all([registerDevice(sub), registerDevice(sub)]);
  const devices = await listAlertDevices();
  assert.equal(devices.length, 1);
  assert.deepEqual(Object.keys(devices[0]).sort(), ["armedMs", "id"]);
  await closeArchive();
  assert.equal(await alertPublicKey(), first);
  await registerDevice(sub);
  assert.equal(await isSubscribed(sub), true);
  assert.deepEqual(await listAlertDevices(), devices);
  process.env.VERCEL_ENV = "preview";
  process.env.VERCEL_GIT_COMMIT_REF = "alert-test";
  assert.notEqual(await alertPublicKey(), first);
  assert.deepEqual(await listAlertDevices(), []);
  delete process.env.VERCEL_ENV;
  await unregisterDevice(sub);
  assert.equal(await isSubscribed(sub), false);
});

test("concurrent touches and replays send once per device, drawing and role; deletion suppresses delivery", async t => {
  const receiver = createECDH("prime256v1");
  const sub = parseSubscription(await fixture(t, receiver));
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  await registerDevice(sub);
  const [{ id }] = await listAlertDevices();
  const level = await newLevel();
  const sent = pushService(t);
  const touch = (role: "A" | "C" | "B", time = now) => dispatchTouch(id, level.id, role, notice, time);
  await Promise.all([touch("A"), touch("A"), touch("A")]);
  await closeArchive();
  await touch("A");
  assert.equal(sent.length, 1);
  const { options, body } = sent[0];
  assert.equal(options.hostname, "web.push.apple.com");
  const { decrypt } = require("http_ece") as { decrypt(data: Buffer, opts: { privateKey: ECDH; authSecret: string }): Buffer };
  assert.deepEqual(JSON.parse(decrypt(body, { privateKey: receiver, authSecret: sub.keys.auth }).toString()), notice);
  assert.match(String(options.headers?.Topic), /^[A-Za-z0-9_-]{1,32}$/);
  assert.equal(options.headers?.TTL, 300);
  await touch("C", now - 1); // Predates arming and drawing creation.
  assert.equal(sent.length, 1);
  // A minute can end after the device was armed while containing earlier prices.
  await dispatchTouch(id, level.id, "C", notice, now, now - 1);
  assert.equal(sent.length, 1);
  await dispatchTouch(id, level.id, "C", notice, now, now + 1);
  assert.equal(sent.length, 1);
  await touch("C");
  assert.equal(sent.length, 2);
  assert.notEqual(sent[1].options.headers?.Topic, options.headers?.Topic);
  await deleteDrawing(level.id);
  await touch("B");
  assert.equal(sent.length, 2);
});

test("failed sends retry with the same topic and expire after five minutes, revoked subscriptions are removed", async t => {
  const sub = parseSubscription(await fixture(t));
  const start = Date.now();
  let now = start;
  t.mock.method(Date, "now", () => now);
  await registerDevice(sub);
  const [{ id }] = await listAlertDevices();
  const level = await newLevel();
  let status = 503;
  const sent = pushService(t, () => status);
  const touch = (role: "A" | "C" | "B", time = start) => dispatchTouch(id, level.id, role, notice, time);
  await assert.rejects(touch("A"), e => e instanceof Error && !e.message.includes("private detail"));
  status = 201;
  now += 60_000;
  await touch("A");
  assert.equal(sent.length, 2);
  assert.equal(sent[1].options.headers?.TTL, 240);
  assert.equal(sent[1].options.headers?.Topic, sent[0].options.headers?.Topic);
  now += 250_000;
  await touch("C");
  assert.equal(sent.length, 2);
  status = 410;
  await touch("B", now);
  assert.equal(await isSubscribed(sub), false);
  await touch("C", now);
  assert.equal(sent.length, 3);
});

test("test alerts require a matching live device and expiration suppresses all sends", async t => {
  const raw = await fixture(t);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const sub = parseSubscription({ ...raw, expirationTime: now + 1000 });
  const sent = pushService(t);
  assert.equal(await sendTestAlert(sub), false);
  await registerDevice(sub);
  const [{ id }] = await listAlertDevices();
  const wrong = parseSubscription({ ...sub, keys: { ...sub.keys, auth: randomBytes(16).toString("base64url") } });
  assert.equal(await sendTestAlert(wrong), false);
  await unregisterDevice(wrong);
  assert.equal(await sendTestAlert(sub), true);
  const level = await newLevel();
  now += 1001;
  assert.deepEqual(await listAlertDevices(), []);
  assert.equal(await sendTestAlert(sub), false);
  await dispatchTouch(id, level.id, "A", notice, now);
  assert.equal(sent.length, 1);
});

test("a new worker recovers an abandoned lease while other subscribed devices receive the same level independently", async t => {
  const sub = parseSubscription(await fixture(t));
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await registerDevice(sub);
  const [first] = await listAlertDevices();
  await registerDevice({ ...sub, endpoint: "https://web.push.apple.com/second" });
  const other = (await listAlertDevices()).find(device => device.id !== first.id)!;
  const level = await newLevel();
  // Model a terminated process that claimed this drawing but never reached the push service.
  await (await archiveDatabase()).query(`INSERT INTO capital_price_alert_deliveries
    (namespace, device_id, drawing_id, role, lease_token, lease_until, delivered) VALUES ($1,$2,$3,'A','abandoned',$4,0)`,
  [drawingNamespace(), first.id, level.id, now + 60_000]);
  await closeArchive();
  const sent = pushService(t);
  const observed = now;
  const touch = (device: string) => dispatchTouch(device, level.id, "A", notice, observed);
  await Promise.all([touch(first.id), touch(other.id)]);
  assert.deepEqual(sent.map(s => s.options.path), ["/second"]);
  now += 60_001;
  await Promise.all([touch(first.id), touch(other.id)]);
  assert.deepEqual(sent.map(s => s.options.path), ["/second", "/Qfixture"]);
  await touch(first.id);
  assert.equal(sent.length, 2);
});

test("a revoked response for old credentials does not erase or suppress the renewed subscription", async t => {
  const sub = parseSubscription(await fixture(t));
  const renewed = { ...sub, keys: { ...sub.keys, auth: randomBytes(16).toString("base64url") } };
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await registerDevice(sub);
  const [{ id }] = await listAlertDevices();
  const level = await newLevel();
  let attempt = 0;
  const sent = pushService(t, async () => {
    if (++attempt > 1) return 201;
    now += 1000;
    await registerDevice(renewed);
    return 410;
  });
  const touch = () => dispatchTouch(id, level.id, "A", notice, now);
  await touch();
  assert.equal(await isSubscribed(renewed), true);
  assert.equal(await isSubscribed(sub), false);
  await touch();
  assert.equal(sent.length, 2);
});

test("an accepted push with a lost response stays final after a restart and lease expiration", async t => {
  const sub = parseSubscription(await fixture(t));
  const observed = Date.now();
  let now = observed;
  t.mock.method(Date, "now", () => now);
  await registerDevice(sub);
  const [{ id }] = await listAlertDevices();
  const level = await newLevel();
  let acceptedByProvider = 0;
  pushService(t, async () => {
    acceptedByProvider++;
    if (acceptedByProvider === 1) throw new Error("connection closed after provider accepted");
    return 201;
  });
  const touch = () => dispatchTouch(id, level.id, "A", notice, observed);
  await assert.rejects(touch());
  await closeArchive();
  now += 60_001;
  await Promise.all([touch(), touch()]);
  assert.equal(acceptedByProvider, 1);
});

test("a failing database acknowledgement after a successful push cannot cause a second send", async t => {
  const sub = parseSubscription(await fixture(t));
  const observed = Date.now();
  let now = observed;
  t.mock.method(Date, "now", () => now);
  await registerDevice(sub);
  const [{ id }] = await listAlertDevices();
  const level = await newLevel();
  const sent = pushService(t);
  const db = await archiveDatabase();
  await db.query(`CREATE TRIGGER fail_ack BEFORE UPDATE OF delivered ON capital_price_alert_deliveries
    WHEN NEW.delivered = 1 BEGIN SELECT RAISE(ABORT, 'ack unavailable'); END`);
  const touch = () => dispatchTouch(id, level.id, "A", notice, observed);
  await assert.rejects(touch());
  assert.equal(sent.length, 1);
  await db.query("DROP TRIGGER fail_ack");
  await closeArchive();
  now += 60_001;
  await touch();
  assert.equal(sent.length, 1);
});

test("rate limiting allows another attempt and a permanent provider rejection is final", async t => {
  const sub = parseSubscription(await fixture(t));
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await registerDevice(sub);
  const [{ id }] = await listAlertDevices();
  const level = await newLevel();
  const observed = now;
  const touch = () => dispatchTouch(id, level.id, "A", notice, observed);
  let status = 429;
  const sent = pushService(t, () => status);
  await assert.rejects(touch());
  status = 403;
  await assert.rejects(touch());
  assert.equal(sent.length, 2);
  now += 60_001;
  await touch();
  assert.equal(sent.length, 2);
});
