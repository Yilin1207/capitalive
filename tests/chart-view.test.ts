import assert from "node:assert/strict";
import test from "node:test";
import { containingBarIndex, engineElementVisible } from "../lib/chart-mcp/chart-view";
import { drawingTitle } from "../lib/chart-mcp/style";

test("anchors land in the containing real UTC candle, including month boundaries and missing bars", () => {
  const seconds = (s: string) => Date.parse(s + "T00:00:00Z") / 1000;
  const opens = ["2024-02-01", "2024-03-01", "2024-05-01"].map(seconds);
  assert.equal(containingBarIndex(opens, seconds("2024-02-29"), "MN1"), 0);
  assert.equal(containingBarIndex(opens, opens[1], "MN1"), 1);
  assert.equal(containingBarIndex(opens, seconds("2024-04-01"), "MN1"), -1);
  assert.equal(containingBarIndex([0, 86400], 14399, "H4"), 0);
  assert.equal(containingBarIndex([0, 86400], 14400, "H4"), -1);
});
test("current engine overlay preserves partially filled gaps and hides inactive pivots", () => {
  const fvg = {
    type: "FVG",
    id: "f",
    status: "tested",
    native_status: "TESTED",
    time: 1,
    confirmed_at: 2,
    upper: 3,
    lower: 2,
    remaining_bounds: { lower: 2, upper: 2.5 },
    fill_status: "PARTIAL",
  } as const;
  assert.ok(engineElementVisible(fvg, false));
  assert.equal(engineElementVisible({ ...fvg, fill_status: "FILLED", remaining_bounds: null }, false), false);
  assert.equal(engineElementVisible({ ...fvg, type: "fractal_low", status: "swept" }, false), false);
  assert.ok(engineElementVisible({ ...fvg, status: "broken" }, true));
});
test("zone labels preserve supplied prices and type without repeating them", () => {
  const zone = {
    id: "z",
    symbol: "NAS100",
    timeframe: "D1",
    layer: "claude",
    type: "zone",
    kind: "SNR",
    bottom: 27000,
    top: 27160,
    start_time: 1,
  } as const;
  for (const label of ["SNR · 27 000–27 160", "W1 SNR 27000 - 27160 · ретест"])
    assert.equal(drawingTitle({ ...zone, label }), label);
  assert.equal(drawingTitle({ ...zone, label: "ретест" }), "SNR · ретест · 27 000–27 160");
});
