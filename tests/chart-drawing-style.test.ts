import assert from "node:assert/strict";
import test from "node:test";
import { drawingColor, drawingTitle, formatDrawingPrice, tradePartStyle, wrapNoteLines } from "../lib/chart-mcp/style";

const level = {
  symbol: "NAS100", timeframe: "H1", layer: "claude", id: "1",
  type: "level", start_time: 1, price: 27500, style: "solid", label: "A",
} as const;
const trade = {
  ...level, type: "trade_plan", direction: "short", entry: 27500, target: 27000, stop: 27600,
  time: 1, thesis: "Example", rr: 5,
} as const;

test("entry direction, target and stop colors match between old explicit labels, roles, points and plans", () => {
  assert.equal(drawingColor(level), "#d6acff");
  assert.equal(drawingColor({ ...level, role: "A", direction: "long" }), "#65d7b3");
  const short = { ...level, label: "A — вход SHORT 27 500" };
  assert.equal(drawingColor(short), "#f28491");
  assert.equal(drawingTitle(short), "A — вход SHORT 27 500");
  assert.equal(drawingTitle({ ...level, role: "A", label: "вход SHORT", direction: "short" }), drawingTitle(short));
  assert.equal(drawingTitle({ ...level, label: "A SHORT 27500" }), drawingTitle(short));
  assert.equal(drawingColor({ ...level, label: "A — short or long?" }), "#d6acff");
  assert.equal(drawingTitle({ ...level, label: "A — retest" }), "A — вход 27 500 · retest");
  assert.equal(drawingColor({ ...level, label: "A possible short swing" }), "#d6acff");
  assert.equal(drawingColor({ ...level, role: "B" }), "#e2bd75");
  const point = { ...level, type: "point", kind: "C", label: "C", time: 1 } as const;
  assert.equal(drawingColor(point), "#a7b2c2");
  assert.equal(drawingTitle(point), "C — стоп 27 500");
  assert.deepEqual(tradePartStyle(trade, "entry"), { title: drawingTitle(short), color: "#f28491" });
  assert.deepEqual(tradePartStyle(trade, "target"), { title: "B — цель 27 000", color: "#e2bd75" });
  assert.deepEqual(tradePartStyle(trade, "stop"), { title: "C — стоп 27 600", color: "#a7b2c2" });
});

test("valid overrides win and malformed persisted colors fall back on each drawing", () => {
  assert.equal(drawingColor({ ...level, role: "B", color: "#F0F" }), "#f0f");
  assert.equal(tradePartStyle({ ...trade, colors: { target: "BLUE" } }, "target").color, "blue");
  assert.equal(tradePartStyle({ ...trade, colors: { entry: "inherit" } }, "entry").color, "#f28491");
  for (const invalid of [" #abc", "red\n", "currentColor", "url(#paint)", "#abc\"/>"]) {
    assert.equal(drawingColor({ ...level, role: "C", color: invalid }), "#a7b2c2");
  }
});

test("labels group indices and preserve FX precision", () => {
  assert.equal(formatDrawingPrice("NAS100", 27500.25), "27 500.25");
  assert.equal(formatDrawingPrice("EURUSD", 1.0876), "1.08760");
  assert.equal(drawingTitle({ ...level, label: "Resistance" }), "Resistance 27 500");
  assert.equal(drawingTitle({ ...level, label: "Resistance 27500" }), "Resistance 27 500");
});

test("notes retain explicit blank lines and wrap long unbroken Unicode words", () => {
  assert.deepEqual(wrapNoteLines("first row\r\n\r\nabcdefghij\n🌷🌷🌷🌷🌷🌷", 5),
    ["first", "row", "", "abcde", "fghij", "🌷🌷🌷🌷🌷", "🌷"]);
  assert.deepEqual(wrapNoteLines("WW iiii", 6, s => [...s].reduce((n, c) => n + (c === "W" ? 3 : 1), 0)), ["WW", "iiii"]);
});
