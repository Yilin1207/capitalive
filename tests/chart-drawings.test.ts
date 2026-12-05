import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { archiveDatabase, closeArchive } from "../lib/archive";
import { createDrawing, clearDrawings, deleteDrawing, listDrawings } from "../lib/chart-mcp/drawings";
import { DrawingInputError } from "../lib/chart-mcp/model";

test("Claude drawings round-trip through SQLite, snap to candles, and respect market and deployment scope", async () => {
  const env = { ...process.env };
  const dir = await mkdtemp(join(tmpdir(), "capital-drawings-"));
  delete process.env.DATABASE_URL;
  delete process.env.VERCEL;
  delete process.env.RAILWAY_ENVIRONMENT_ID;
  delete process.env.VERCEL_ENV;
  delete process.env.VERCEL_TARGET_ENV;
  process.env.ARCHIVE_SQLITE_PATH = join(dir, "drawing.sqlite");
  const open = 1765152000;
  const market = {
    getLatestPrice: async () => 100,
    getCandleOpen: async (_symbol: string, _timeframe: string, t: number) =>
      [open, open + 7200].find(bar => t >= bar && t < bar + 3600) ?? null,
  };
  const scope = { symbol: "NAS100", timeframe: "H1" };
  const range = { ...scope, start_time: open + 10, end_time: open + 7200, label: " Test " };
  try {
    const level = await createDrawing("level", { ...range, price: 102, color: "#FFA000", style: "dashed", role: "A", direction: "short" }, market);
    assert.deepEqual([level.role, level.direction, level.color], ["A", "short", "#ffa000"]);
    assert.equal(level.type, "level");
    assert.equal(level.layer, "claude");
    assert.equal(level.anchor_timeframe, "H1");
    assert.equal(level.label, "Test");
    assert.equal(level.start_time, open);
    assert.equal(level.end_time, open + 7200);
    assert.equal(level.anchor_time, open + 10);
    assert.equal(level.anchor_end_time, open + 7200);
    const dr = await createDrawing("dr", { ...range, high: 110, low: 98, color: "VIOLET" }, market);
    assert.equal(dr.color, "violet");
    assert.equal(dr.eq, 104);
    const zone = await createDrawing("zone", { ...range, top: 104, bottom: 100, kind: "FVG", color: "#ABC" }, market);
    assert.equal(zone.color, "#abc");
    const point = await createDrawing("point", { ...scope, time: new Date(open * 1000).toISOString(), price: 99, kind: "A", label: "A", direction: "long", color: "LIME" }, market);
    assert.deepEqual([point.direction, point.color], ["long", "lime"]);
    assert.equal(point.time, open);
    const trade = await createDrawing("trade_plan", { ...scope, time: open, entry: 100, stop: 103, target: 94, thesis: "Test short", colors: { entry: "#ABC", target: "Gold", stop: "Gray" } }, market);
    assert.deepEqual(trade.colors, { entry: "#abc", target: "gold", stop: "gray" });
    const note = await createDrawing("note", { ...scope, time: open + 12, price: 100, text: " First\r\nSecond ", color: "GOLD" }, market);
    assert.deepEqual([note.time, note.text, note.color], [open, "First\nSecond", "gold"]);
    assert.equal(note.anchor_time, open + 12);
    assert.equal(trade.rr, 2);
    assert.equal(trade.direction, "short");
    const late = open + 17 * 3600 + 5 * 60;
    const restricted = await createDrawing("note", { ...scope, timeframe: "D1", visible_on: ["D1", "H4"],
      time: late, price: 100, text: "Visible on two timeframes" }, {...market, getCandleOpen:async()=>open});
    assert.equal(restricted.anchor_time,late);
    assert.equal(restricted.time,open);
    assert.deepEqual(restricted.visible_on, ["D1", "H4"]);
    // Simulate an actual drawing payload written by the preceding release.
    const legacy = {...level};
    delete legacy.anchor_timeframe;
    delete legacy.anchor_time;
    delete legacy.anchor_end_time;
    await (await archiveDatabase()).query("UPDATE capital_claude_drawings SET payload=$1 WHERE id=$2", [JSON.stringify(legacy),level.id]);
    await closeArchive();
    const saved = await listDrawings(scope.symbol, scope.timeframe);
    assert.equal((await listDrawings("NAS100")).length, 7);
    assert.equal((await listDrawings("NAS100","H4")).length, 7);
    assert.equal((await listDrawings("NAS100","W1")).length, 6);
    const row = (await (await archiveDatabase()).query("SELECT payload FROM capital_claude_drawings WHERE id=$1", [level.id]))[0];
    const migrated = { ...level, anchor_time:level.start_time, anchor_end_time:level.end_time };
    assert.deepEqual(JSON.parse(row.payload), migrated);
    assert.deepEqual(await clearDrawings("NAS100","D1"), [restricted.id]);
    await closeArchive();
    assert.deepEqual(new Map(saved.map(d => [d.id, d])), new Map([migrated, dr, zone, point, trade, note].map(d => [d.id, d])));
    assert.deepEqual(await listDrawings("EU50", "H1"), []);
    assert.deepEqual(await clearDrawings("NAS100", "H4"), []);
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_REF = "topic/one";
    assert.equal(await deleteDrawing(level.id), null);
    await createDrawing("dr", { ...range, high: 110, low: 98 }, market);
    process.env.VERCEL_GIT_COMMIT_REF = "topic/two";
    assert.deepEqual(await clearDrawings("NAS100", "H1"), []);
    process.env.VERCEL_ENV = "production";
    assert.deepEqual(await listDrawings("NAS100", "H1"), []);
    delete process.env.VERCEL_ENV;
    assert.deepEqual(await deleteDrawing(point.id), point);
    assert.equal(await deleteDrawing(point.id), null);
    assert.deepEqual(new Set(await clearDrawings(scope.symbol, scope.timeframe)), new Set([level.id, dr.id, zone.id, trade.id, note.id]));
    assert.deepEqual(await listDrawings(scope.symbol, scope.timeframe), []);

    for (const [type, args] of [
      ["level", { ...range, price: 1, style: "solid" }],
      ["level", { ...range, price: 10000, style: "solid" }],
      ["level", { ...range, price: 100, style: "curve" }],
      ["level", { ...range, price: 100, style: "dashed", color: "url(https://example.org)" }],
      ["zone", { ...range, top: 90, bottom: 99, kind: "SNR" }],
      ["dr", { ...range, low: 100, high: 100 }],
      ["dr", { ...range, low: 100, high: 102, end_time: open - 1 }],
      ["dr", { ...range, low: 100, high: 102, end_time: open + 3601 }],
      ["point", { ...scope, time: open, price: Infinity, kind: "A", label: "A" }],
      ["point", { ...scope, time: open, price: 100, kind: "x", label: "A" }],
      ["point", { ...scope, time: open, price: 100, kind: "A", label: " " }],
      ["level", { ...range, price: 100, style: "solid", role: "other" }],
      ["point", { ...scope, time: open, price: 100, kind: "A", label: "A", direction: "sideways" }],
      ["note", { ...scope, time: open, price: 100, text: "x".repeat(2001) }],
      ["note", { ...scope, time: open, price: 100, text: " " }],
      ["note", { ...scope, time: open, price: 100, text: "hello", color: "currentColor" }],
      ["note", { ...scope, time: open, price: 100, text: "hello", visible_on: [] }],
      ["note", { ...scope, time: open, price: 100, text: "hello", visible_on: ["D1", "X"] }],
      ["trade_plan", { ...scope, time: open, entry: 100, stop: 98, target: 104, thesis: "Test", colors: { entry: "url(#evil)" } }],
      ["trade_plan", { ...scope, time: open, entry: 100, stop: 98, target: 104, thesis: "Test", colors: { reward: "#fff" } }],
      ["trade_plan", { ...scope, time: open, entry: 100, stop: 98, target: 99, thesis: "Bad geometry" }],
      ["trade_plan", { ...scope, time: open, entry: 100, stop: 100, target: 104, thesis: "No risk" }],
    ] as const) {
      await assert.rejects(createDrawing(type, args, market), DrawingInputError);
    }
    assert.deepEqual(await listDrawings(scope.symbol, scope.timeframe), []);
  } finally {
    await closeArchive();
    process.env = env;
    await rm(dir, { recursive: true, force: true });
  }
});
