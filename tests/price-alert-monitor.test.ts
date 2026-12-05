import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { archiveDatabase, closeArchive, saveQuote } from "../lib/archive";
import { createDrawing, deleteDrawing, drawingNamespace } from "../lib/chart-mcp/drawings";
import type { ChartDrawing, DrawingType } from "../lib/chart-mcp/model";
import { loadAlertRoster, scanPriceAlerts } from "../lib/price-alerts/monitor";
import { listAlertDevices, parseSubscription, registerDevice } from "../lib/price-alerts/store";

const minute = 60_000;
const hour = Date.parse("2026-01-08T12:00:00Z");
const now = hour + 5 * minute + 30_000;
const iso = (ms: number) => new Date(ms).toISOString();
const market = { getLatestPrice: async () => 100, getCandleOpen: async () => hour / 1000 };

async function setup(t: TestContext) {
  const env = { ...process.env };
  const dir = await mkdtemp(join(tmpdir(), "capital-alert-monitor-"));
  for (const name of ["DATABASE_URL", "VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV", "RAILWAY_ENVIRONMENT_ID"]) delete process.env[name];
  Object.assign(process.env, { ARCHIVE_SQLITE_PATH: join(dir, "db.sqlite"), CAPITAL_API_BASE_URL: "https://demo-api-capital.backend-capital.com",
    CAPITAL_API_KEY: "test", CAPITAL_IDENTIFIER: "test", CAPITAL_API_PASSWORD: "test" });
  t.after(async () => {
    await closeArchive();
    process.env = env;
    await rm(dir, { recursive: true, force: true });
  });
  await listAlertDevices();
  return async function draw(type: DrawingType, extra: Record<string, unknown>, createdMs = hour) {
    const drawing = await createDrawing(type, { symbol: "NAS100", timeframe: "H4", time: hour / 1000,
      start_time: hour / 1000, style: "solid", label: "уровень", ...extra }, market);
    await (await archiveDatabase()).query("UPDATE capital_claude_drawings SET created_ms = $1 WHERE id = $2", [createdMs, drawing.id]);
    return drawing.id;
  };
}

function bar(start: number, low: number, high: number, spread = 1) {
  const price = (bid: number) => ({ bid, ask: bid + spread });
  return { snapshotTimeUTC: iso(start).slice(0, 19), lowPrice: price(low), highPrice: price(high),
    openPrice: price(low), closePrice: price(low) };
}

async function tick(at: number, bid: number, extra: Partial<Parameters<typeof saveQuote>[0]> = {}) {
  await saveQuote({ symbol: "NAS100", epic: "US100", bid, ask: bid + 1, environment: "demo",
    provider_timestamp: iso(at), received_at_utc: iso(at + 10), fetched_at_utc: iso(at + 10),
    source_type: "WEBSOCKET", age_seconds: 0, market_status: null, ...extra });
}

const devices = async () => [{ id: "device", armedMs: hour }];
type ScanOptions = NonNullable<Parameters<typeof scanPriceAlerts>[0]>;
type Delivery = Parameters<NonNullable<ScanOptions["dispatch"]>>;

test("no device or eligible drawing means no Capital.com price requests", async t => {
  const draw = await setup(t);
  const calls: unknown[] = [];
  const prices = async (...args: unknown[]) => { calls.push(args); return { prices: [] }; };
  const empty = await scanPriceAlerts({ now: () => now, devices: async () => [], prices });
  assert.equal(empty.devices, 0);
  await draw("note", { price: 100, text: "A–B–C" });
  await draw("level", { price: 100, label: "Around A" });
  await draw("point", { price: 100, kind: "fractal_low", label: "B — цель" });
  const inactive = await scanPriceAlerts({ now: () => now, devices, prices });
  assert.equal(inactive.devices, 1);
  assert.equal(inactive.levels, 0);
  assert.deepEqual(inactive.coverage, []);
  assert.deepEqual(calls, []);
});

test("one shared Capital.com MINUTE request covers intraminute A/B/C, explicit and legacy chart roles, visible timeframe, UTC delay and exact saved prices", async t => {
  const draw = await setup(t);
  const plan = await draw("trade_plan", { entry: 100.025, target: 105, stop: 95, thesis: "plan", visible_on: ["D1"] });
  const point = await draw("point", { price: 105, kind: "B" });
  const role = await draw("level", { price: 95, role: "C" });
  const legacy = await draw("level", { price: 100, label: "A — вход long" });
  const deliveries: Delivery[] = [];
  const requests: unknown[][] = [];
  const result = await scanPriceAlerts({ now: () => now, devices,
    dispatch: async (...args) => { deliveries.push(args); },
    prices: async (...args) => {
      requests.push(args);
      return { prices: [bar(hour + minute, 95, 105)] };
    } });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].slice(0, 2), ["US100", "MINUTE"]);
  assert.equal(result.levels, 6);
  assert.deepEqual(deliveries.map(([d, id, r]) => [d, id, r]).sort(),
    [[plan,"A"],[plan,"B"],[plan,"C"],[point,"B"],[role,"C"],[legacy,"A"]].map(([id,r]) => ["device",id,r]).sort());
  const [, , , note, observedMs, startMs] = deliveries.find(([,id,r]) => id === plan && r === "A")!;
  assert.equal(observedMs, hour + 2 * minute - 1);
  assert.equal(startMs, hour + minute);
  assert.equal(note.timeframe, "D1");
  assert.equal(note.symbol, "NAS100");
  assert.match(note.title + note.body, /вход/i);
  assert.match(note.body, /100\.025/);
  assert.match(note.body, /BID/);
  assert.match(note.body, /12:01.*12:02.*UTC/);
  assert.match(note.body, /задержк/i);
  assert.deepEqual(result.coverage[0].missingMinutes, [hour + 2*minute, hour + 3*minute, hour + 4*minute]);
});

test("no crossings are inferred across gaps, ASK-only touches, open bars, or outside the bounded retry window", async t => {
  const draw = await setup(t);
  await draw("level", { role: "B", price: 100 });
  const deliveries: Delivery[] = [];
  const bad = bar(hour + 2 * minute, 90, 105);
  const input = [
    bar(hour, 90, 110), // Too old to establish a touch in the five-minute window.
    bar(hour + minute, 91, 99, 2), // ASK crosses 100; BID stays below.
    bad, { ...bad, highPrice: { bid: 103, ask: 104 } }, // Conflicting duplicates.
    bar(hour + 3 * minute, 101, 106), // Gap jumps across 100.
    { ...bar(hour + 4 * minute, 99, 101), snapshotTimeUTC: undefined, snapshotTime: iso(hour + 4 * minute) },
    bar(hour + 5 * minute, 99, 101), // Still open.
    bar(hour + 6 * minute, 99, 101), // Future.
  ];
  const result = await scanPriceAlerts({ now: () => now, devices, dispatch: async (...args) => { deliveries.push(args); },
    prices: async () => ({ prices: input }) });
  assert.deepEqual(deliveries, []);
  assert.deepEqual(result.coverage[0].missingMinutes, [hour + 2 * minute, hour + 4 * minute]);
});

test("partial first minute requires an exact fresh post-arm BID tick per drawing and device", async t => {
  const draw = await setup(t);
  const at = hour + 5 * minute;
  const checked = at + 55_000;
  const point = await draw("point", { kind: "A", price: 100 }, at + 10_000);
  for (const price of [97, 98, 99, 101, 102, 103, 104, 106]) await draw("point", { kind: "B", price }, at + 10_000);
  await tick(at + 8_000, 97); // Before the drawings were created.
  await tick(at + 13_000, 98); // Before both subscriptions.
  await tick(at + 16_000, 100); // Exact BID for the first device only.
  await tick(at + 17_000, 99, { source_type: "REST" });
  await tick(at + 18_000, 101, { environment: "live" });
  await tick(at + 19_000, 102, { epic: "WRONG" });
  await tick(at + 20_000, 103, { provider_timestamp: null });
  await tick(at + 21_000, 104, { received_at_utc: iso(checked + 1) });
  await tick(at + 22_000, 106, { received_at_utc: iso(at + 43_000) }); // Stale on arrival.
  const deliveries: Delivery[] = [];
  let requests = 0;
  const result = await scanPriceAlerts({ now: () => checked, devices: async () => [
    { id: "early", armedMs: at + 15_000 }, { id: "late", armedMs: at + 18_000 }],
    dispatch: async (...args) => { deliveries.push(args); },
    prices: async () => { requests++; return { prices: [bar(at, 95, 105)] }; } });
  assert.equal(requests, 0);
  assert.deepEqual(deliveries.map(([device,id,r,,observed]) => [device,id,r,observed]), [["early",point,"A",at+16_000]]);
  assert.match(deliveries[0][3].body, /12:05:16.*UTC/);
  assert.equal(result.coverage[0].minuteSource, "not_due");
});

test("a just-closed bar beginning before arming never fires, including for a later device or drawing", async t => {
  const draw = await setup(t);
  const before = await draw("point", { kind: "A", price: 100 });
  const after = await draw("point", { kind: "C", price: 100 }, hour + 4 * minute + 15_000);
  const deliveries: Delivery[] = [];
  await scanPriceAlerts({ now: () => now, devices: async () => [
    { id: "early", armedMs: hour }, { id: "late", armedMs: hour + 4 * minute + 5_000 }],
    dispatch: async (...args) => { deliveries.push(args); },
    prices: async () => ({ prices: [bar(hour + 4 * minute, 99, 101)] }) });
  assert.deepEqual(deliveries.map(([device,id]) => [device,id]), [["early",before]]);
  assert.ok(deliveries.every(([,id]) => id !== after));
});

test("price outages leave missing minutes visible, while distinct symbols, tick evidence and other deliveries continue", async t => {
  const draw = await setup(t);
  for (const symbol of ["JP225", "NAS100"] as ChartDrawing["symbol"][]) {
    await draw("trade_plan", { symbol, entry: 100, stop: 95, target: 105, thesis: "plan" });
  }
  await tick(now - 1_000, 100, { epic: "J225", symbol: "JP225" });
  const deliveries: Delivery[] = [];
  const result = await scanPriceAlerts({ now: () => now, devices,
    dispatch: async (...args) => { if (args[3].symbol === "NAS100" && args[2] === "A") throw new Error("unavailable"); deliveries.push(args); },
    prices: async epic => { if (epic === "J225") throw new Error("unavailable"); return { prices: [bar(hour + 4 * minute,95,105)] }; } });
  assert.deepEqual(deliveries.map(([, , r, n]) => n.symbol + "-" + r).sort(), ["JP225-A","NAS100-B","NAS100-C"]);
  assert.equal(result.dispatchErrors, 1);
  const outage = result.coverage.find(row => row.symbol === "JP225")!;
  assert.equal(outage.minuteSource, "unavailable");
  assert.equal(outage.missingMinutes.length, 4);
});

test("registered device reads its saved drawing and bounded raw BID price endpoint through the production scanner", async t => {
  const draw = await setup(t);
  let clock = hour;
  t.mock.method(Date, "now", () => clock);
  const id = await draw("level", { role: "C", price: 99 });
  await registerDevice(parseSubscription({ endpoint: "https://web.push.apple.com/monitor-test", keys: {
    p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url"),
  } }));
  const urls: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.pathname === "/api/v1/session") return Response.json({}, { headers: { CST: "test", "X-SECURITY-TOKEN": "test" } });
    if (url.pathname === "/api/v1/prices/US100") return Response.json({ prices: [bar(hour + 4 * minute, 99, 101)] });
    throw new Error("Unexpected network request");
  });
  clock = now;
  const deliveries: Delivery[] = [];
  const result = await scanPriceAlerts({ dispatch: async (...args) => { deliveries.push(args); } });
  assert.equal(result.matched, 1);
  assert.equal(deliveries[0][1], id);
  const [query] = urls.filter(url => url.pathname.includes("/prices/")).map(url => Object.fromEntries(url.searchParams));
  assert.deepEqual(query, { resolution: "MINUTE", max: "4", from: "2026-01-08T12:01:00", to: "2026-01-08T12:04:59" });
  await deleteDrawing(id);
  const empty = await scanPriceAlerts();
  assert.equal(empty.levels, 0);
  assert.equal(urls.length, 2);
});

async function addDevice(path: string) {
  await registerDevice(parseSubscription({ endpoint: "https://web.push.apple.com/" + path, keys: {
    p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") } }));
}

test("serialized roster checks fresh bars while the entire archive is offline; idle minute makes no dispatch", async t => {
  const draw = await setup(t);
  let clock = hour;
  t.mock.method(Date, "now", () => clock);
  await addDevice("private-endpoint");
  await draw("point", { kind: "A", price: 100 });
  const encoded = JSON.stringify(await loadAlertRoster());
  assert.doesNotMatch(encoded, /private-endpoint|p256dh|push\.apple\.com/);
  await closeArchive();
  delete process.env.ARCHIVE_SQLITE_PATH;
  clock = now;
  let reads = 0;
  const result = await scanPriceAlerts({ roster: JSON.parse(encoded), useArchivedTicks: false,
    prices: async () => { reads++; return { prices: [bar(hour + 4 * minute, 90, 95)] }; } });
  assert.equal(reads, 1);
  assert.equal(result.matched, 0);
  assert.equal(result.dispatchErrors, 0);
  assert.equal(result.coverage[0].completeMinutes, 1);
  assert.equal(result.coverage[0].tickSource, "not_checked");
});

test("refreshed roster skips accepted and committed device roles, keeps retryable roles, and retires fully spent symbols", async t => {
  const draw = await setup(t);
  let clock = hour;
  t.mock.method(Date, "now", () => clock);
  await addDevice("first");
  const [first] = await listAlertDevices();
  await addDevice("second");
  const second = (await listAlertDevices()).find(d => d.id !== first.id)!;
  const plan = await draw("trade_plan", { entry: 100, stop: 95, target: 105, thesis: "plan" });
  const point = await draw("point", { symbol: "JP225", kind: "A", price: 100 });
  const db = await archiveDatabase();
  const save = (device: string, id: string, role: string, state: number, leaseUntil = hour) =>
    db.query(`INSERT INTO capital_price_alert_deliveries(namespace, device_id, drawing_id, role, lease_token, lease_until, delivered)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [drawingNamespace(), device, id, role, "lease", leaseUntil, state]);
  for (const { id } of [first, second]) {
    await save(id, point, "A", 1);
    await save(id, plan, "C", 2);
  }
  await save(first.id, plan, "A", 1);
  await save(first.id, plan, "B", 2, now + minute); // In flight, may still get an explicit retryable rejection.
  await save(second.id, plan, "B", 0);
  clock = now;
  const roster = await loadAlertRoster();
  assert.equal(roster.devices.length, 2);
  assert.deepEqual(roster.levels.map(l => [l.role, l.deviceIds.slice().sort()]).sort(),
    [["A", [second.id]], ["B", [first.id, second.id].sort()]]);
  const deliveries: Delivery[] = [];
  const requests: string[] = [];
  await scanPriceAlerts({ roster, useArchivedTicks: false, prices: async epic => {
    requests.push(epic); return { prices: [bar(hour + 4 * minute, 95, 105)] };
  }, dispatch: async (...args) => { deliveries.push(args); } });
  assert.deepEqual(requests, ["US100"]);
  assert.deepEqual(deliveries.map(([id,,role]) => [id,role]).sort(), [[second.id,"A"],[second.id,"B"],[first.id,"B"]].sort());
  await save(second.id, plan, "A", 2);
  clock += minute;
  await db.query("UPDATE capital_price_alert_deliveries SET delivered = 1 WHERE delivered = 0");
  const spent = await loadAlertRoster();
  assert.deepEqual(spent.levels, []);
  const result = await scanPriceAlerts({ roster: spent, useArchivedTicks: false,
    prices: async epic => { requests.push(epic); return { prices: [] }; } });
  assert.equal(result.levels, 0);
  assert.deepEqual(requests, ["US100"]);
});
