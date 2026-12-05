import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import test from "node:test";
import sharp from "sharp";
import { chartPng } from "../lib/chart-png";
import type { Candle } from "../lib/candle-data";
import { snapshotSvg } from "../lib/chart-mcp/snapshot";
import { tradePartStyle } from "../lib/chart-mcp/style";
import { chartTheme, contrastLabel, contrastRatio, labelBacking } from "../lib/chart-mcp/theme";

test("axis, role, zone and badge labels have WCAG text contrast on their actual theme fills", () => {
  for (const ink of [chartTheme.axis, chartTheme.up, chartTheme.down, chartTheme.target, chartTheme.text]) {
    assert.equal(labelBacking(ink), chartTheme.background);
    assert.ok(contrastRatio(ink, chartTheme.background) >= 4.5, ink);
  }
  for (const fill of [chartTheme.crosshair, chartTheme.down, chartTheme.up, "#785010", "#000", "blue", "red", "gray"]) {
    assert.ok(contrastRatio(fill, contrastLabel(fill)) >= 4.5, fill);
    assert.ok(contrastRatio(fill, labelBacking(fill)) >= 4.5, fill);
  }
});

for (const tf of ["D1", "H4"] as const) {
  test("NAS100 " + tf + " matches the reviewed chart image", async () => {
    const fixture = JSON.parse(readFileSync("tests/fixtures/htf-NAS100.json", "utf8"));
    const candles = (fixture.data[tf].candles as Candle[]).filter(c => c.is_closed).slice(-55).map(c => ({
      time: Date.parse(c.time) / 1000, open: c.open.bid!, high: c.high.bid!, low: c.low.bid!, close: c.close.bid!, is_closed: true,
    }));
    const origin = candles.at(-12)!;
    const entry = origin.close, distance = Math.max(1, origin.high - origin.low);
    const sign = tf === "D1" ? -1 : 1;
    const scope = { symbol:"NAS100", timeframe:tf, layer:"claude" } as const;
    const plan = { ...scope, id:"plan", type:"trade_plan", direction:sign < 0 ? "short" : "long", entry,
      stop:entry - sign * distance, target:entry + sign * 2 * distance, rr:2, time:origin.time,
      thesis:"Наблюдение за реакцией внутри зоны" } as const;
    const zone = { ...scope, id:"zone", type:"zone", kind:tf === "D1" ? "SNR" : "FVG", label:"Зона реакции",
      start_time:candles.at(-32)!.time, top:entry + distance / 2, bottom:entry - distance / 2 } as const;
    // The zone is deliberately saved after the plan to exercise role-based paint order.
    const svg = snapshotSvg("NAS100",tf,candles,[],[plan,zone]);
    assert.ok(svg.includes(">" + tradePartStyle(plan,"entry").title + "</text>"), "entry price must be readable in full");
    const png = chartPng(svg);
    const dir = "tests/fixtures/chart-theme";
    const path = dir + "/NAS100-" + tf + ".png";
    if (process.env.UPDATE_CHART_GOLDENS === "1") {
      mkdirSync(dir,{recursive:true});
      writeFileSync(path,png);
    }
    const pixels = (p:Buffer) => sharp(p).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    const actual = await pixels(png), expected = await pixels(readFileSync(path));
    assert.equal(actual.info.width,1200);
    assert.equal(actual.info.height,640);
    assert.deepEqual(actual.info,expected.info);
    // Allow small platform-specific glyph antialiasing differences, never missing geometry.
    let changed=0;
    for (let i=0; i<actual.data.length; i+=4) {
      if ([0,1,2].some(c=>Math.abs(actual.data[i+c]-expected.data[i+c])>12)) changed++;
    }
    assert.ok(changed <= 100, changed+" pixels differ from "+path);
  });
}
