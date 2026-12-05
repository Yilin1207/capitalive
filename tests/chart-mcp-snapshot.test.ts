import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { chartPng } from "../lib/chart-png";
import type { getElements } from "../lib/chart-mcp/market";
import type { ChartDrawing } from "../lib/chart-mcp/model";
import { snapshotSvg } from "../lib/chart-mcp/snapshot";

type Element = Awaited<ReturnType<typeof getElements>>["elements"][number];
const start = Date.UTC(2025, 0, 10, 8) / 1000;
const candles = Array.from({ length: 15 }, (_, i) => ({
  time: start + 14400 * i, open: i % 2 ? 110 : 98, high: 115 + i / 3,
  low: 90 + i / 3, close: i % 2 ? 98 : 110, is_closed: i < 14,
}));
const base = { symbol: "NAS100", timeframe: "H4", layer: "claude", id: "one" } as const;
const span = { ...base, start_time: candles[2].time, end_time: candles[10].time, label: 'A<&B' };
const drawings: ChartDrawing[] = [
  { ...span, type: "level", style: "dashed", price: 101, color: "#ff00ff" },
  { ...span, type: "zone", kind: "SNR", top: 108, bottom: 101 },
  { ...span, type: "dr", high: 111, eq: 103, low: 95 },
  { ...base, type: "point", time: candles[6].time, price: 105, kind: "fractal_low", label: 'A<&B' },
  { ...base, type: "trade_plan", time: candles[7].time, entry: 105, stop: 97, target: 115, rr: 1.25, direction: "long", thesis: 'A<&B' },
];
const common = { id: "level", lower: 98, upper: 108, time: candles[4].time, confirmed_at: candles[6].time, status: "active", native_status: "ACTIVE" };
const elements: Element[] = [
  { ...common, type: "SNR" }, { ...common, type: "RB", upper: 98, price: 98 },
  { ...common, type: "FVG", remaining_bounds: { lower: 98, upper: 103 }, fill_status: "PARTIAL" },
  { ...common, type: "DR", equilibrium: 103 },
  { ...common, type: "fractal_high", price: 108, lower: 108 },
  { ...common, type: "fractal_low", price: 98, upper: 98, status: "swept", swept_at: candles[9].time },
];
const render = (pa: Element[] = [], notes: ChartDrawing[] = []) => snapshotSvg("NAS100", "H4", candles, pa, notes, "all", true);
async function plot(svg: string) {
  return sharp(chartPng(svg)).extract({ left: 40, top: 110, width: 1020, height: 400 }).raw().toBuffer();
}

test("chart furniture and both grid directions follow the selected theme", () => {
  const plain = snapshotSvg("NAS100", "H4", candles, [], []);
  const gridded = snapshotSvg("NAS100", "H4", candles, [], [], "claude", false, true);
  assert.match(plain, /<rect width="1200" height="640" fill="#16171B"/);
  assert.match(plain, /<g[^>]*opacity="0\.04"[^>]*><text[^>]*text-anchor="middle"[^>]*>NAS100 · H4</);
  assert.doesNotMatch(plain, /Claude drawings|CAPITALIVE|DR \/ EQ/);
  const header = [...plain.matchAll(/<text [^>]*y="([^"]+)"[^>]*>([^<]+)<\/text>/g)]
    .filter(match => Number(match[1]) < 60);
  assert.equal(new Set(header.map(match => match[1])).size, 1);
  assert.match(header.map(match => match[2]).join(" "), /NAS100.*H4.*O.*H.*L.*C/);
  const withoutGrid = [...plain.matchAll(/<line /g)].length;
  assert.equal([...gridded.matchAll(/<line /g)].length, withoutGrid + 7 + 6);
  assert.equal(withoutGrid, candles.length + 1, "only wicks and the last price line are visible");
  assert.match(plain, /fill="#9598A1" font-size="1[12]"[^>]*>2025|fill="#9598A1" font-size="1[12]"[^>]*>01-10/);
});

test("the forming candle, wick, dashed last price and right-axis badge follow the last bar's direction", () => {
  for (const [close, color] of [[110, "#26A69A"], [96, "#F23645"]] as const) {
    const svg = snapshotSvg("NAS100", "H4", [{...candles.at(-1)!, close, is_closed:false}], [], []);
    assert.match(svg, new RegExp(`<line [^>]+stroke="${color}" stroke-width="1"\\/><rect [^>]+fill="${color}"\\/>`));
    assert.match(svg, new RegExp(`<line [^>]*x2="1100"[^>]*stroke="${color}"[^>]*stroke-dasharray=`));
    assert.match(svg, new RegExp(`<rect x="1100"[^>]*fill="${color}"[^>]*\\/><text [^>]*>${close}\\.00<`));
  }
});

test("renders a bounded PNG with candle bodies and distinct plotted geometry for every overlay type", async () => {
  const png = chartPng(render());
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const { width, height } = await sharp(png).metadata();
  assert.ok(width! <= 1200 && height! > 400);
  const plain = await plot(render());
  const flat = candles.map(c => ({ ...c, open: c.close }));
  assert.ok(!plain.equals(await plot(snapshotSvg("NAS100", "H4", flat, [], []))), "candlestick bodies");
  for (const item of elements) assert.ok(!plain.equals(await plot(render([item]))), item.type);
  for (const item of drawings) assert.ok(!plain.equals(await plot(render([], [item]))), item.type);
});

test("only visible geometry is plotted and stored label text is escaped", async () => {
  const plain = await plot(render());
  const offscreen = [
    { ...span, type: "level", style: "solid", price: 20000 },
    { ...span, type: "level", style: "solid", price: 105, end_time: start - 1, start_time: start - 30000 },
    { ...base, type: "point", time: start - 30000, price: 105, kind: "A", label: "old" },
  ] satisfies ChartDrawing[];
  assert.ok(plain.equals(await plot(render([], offscreen))));
  for (const item of drawings) assert.ok(render([], [item]).includes("A&lt;&amp;B"), item.type);
  assert.ok(!render([], [{ ...span, type: "level", style: "solid", price: 101, color: 'url(https://example.org/image.svg)' }]).includes("url(https"));
  const pivot = elements.at(-1)!;
  const active = { ...pivot, status: "active", native_status: "ACTIVE", swept_at: null };
  assert.ok(!(await plot(render([pivot]))).equals(await plot(render([active]))), "swept fractal is visibly distinct");
});

test("a filled part of an FVG never projects across later candles", async () => {
  const later = (e: Element) => sharp(chartPng(render([e])))
    .extract({ left: 580, top: 110, width: 215, height: 390 }).raw().toBuffer();
  const partial = elements[2];
  const residual = { ...partial, upper: 103, lower: 98 };
  assert.ok((await later(partial)).equals(await later(residual)), "only residual bounds extend right");
  const filled = { ...partial, fill_status: "FILLED", remaining_bounds: null };
  assert.ok((await later(filled)).equals(await later({ ...filled, status: "invalidated" })), "no live band after full fill");
});

test("a level's priced label sits in the gutter and its line extends to the right edge", () => {
  const level = { ...span, type: "level", price: 101, style: "solid", color: "#ff00ff" } as const;
  for (const end_time of [candles[10].time, undefined]) {
    const svg = render([], [{ ...level, end_time }]);
    const stroke = svg.match(/<line [^>]*stroke="#ff00ff"[^>]*\/>/)?.[0] ?? "";
    const title = svg.match(/<text [^>]*>[^<]*A&lt;&amp;B[^<]*<\/text>/)?.[0] ?? "";
    const attr = (element: string, name: string) => Number(element.match(new RegExp(` ${name}="([^"]+)"`))?.[1]);
    assert.match(title, /101/);
    assert.match(title, /text-anchor="end"/);
    assert.equal(attr(stroke, "x2"),1100);
    assert.ok(attr(title, "x") > 886 && attr(title, "x") < 1100);
    assert.ok(attr(title, "y") < attr(stroke, "y1"));
    assert.equal(attr(title, "font-size"), 12);
    assert.ok(attr(stroke, "stroke-width") <= 1);
  }
});

test("translucent drawing fills preserve the candle body underneath", async () => {
  const region = (svg: string, x: number) => sharp(chartPng(svg))
    .extract({ left: x, top: 330, width: 4, height: 3 }).raw().toBuffer();
  const plain = render();
  const plan = drawings.find(d => d.type === "trade_plan")!;
  for (const drawing of [drawings[1], drawings[2], { ...plan, time: candles[4].time }]) {
    const svg = render([], [drawing]);
    // The green candle at bar 4 is centered at x=288; x=305 is its adjacent gap.
    assert.deepEqual(await region(svg, 288), await region(plain, 288), drawing.type);
    assert.notDeepEqual(await region(svg, 305), await region(plain, 305), drawing.type);
  }
});

test("trade entries change with direction while targets and stops have distinct priced labels", () => {
  const plan = { ...base, type: "trade_plan", time: candles[7].time, entry: 105, stop: 97,
    target: 115, rr: 1.25, direction: "long", thesis: "Hold on retest" } as const;
  for (const direction of ["long", "short"] as const) {
    const short = direction === "short";
    const svg = render([], [{ ...plan, direction, target: short ? 97 : 115, stop: short ? 115 : 97 }]);
    for (const [color, price] of [[short ? "#F23645" : "#26A69A", 105], ["#E0A030", short ? 97 : 115],
      ["#9598A1", short ? 115 : 97]] as const) {
      assert.match(svg, new RegExp(`<text [^>]*fill="${color}"[^>]*>[^<]*${price}[^<]*</text>`));
    }
    assert.match(svg, /Hold on retest/);
    assert.match(svg, /1\.25/);
  }
});

test("zones stay below the red risk and green reward, independent of drawing order and direction", async () => {
  const zone = { ...span, type: "zone", kind: "FVG", label: "Retest", top: 115, bottom: 97, color: "#abcdef" } as const;
  const plan = drawings.find(d => d.type === "trade_plan")!;
  for (const direction of ["long", "short"] as const) {
    const trade = { ...plan, direction, stop: direction === "long" ? 97 : 115, target: direction === "long" ? 115 : 97,
      colors: { entry: "#111111", stop: "#222222", target: "#333333" } };
    const svg = render([], [trade, zone]);
    assert.ok((await plot(svg)).equals(await plot(render([], [zone, trade]))), "inserting a zone after a plan changed the plot");
    const planFills = [...svg.matchAll(/<rect [^>]*fill="(#[0-9A-F]+)" fill-opacity="0\.12"[^>]*\/>/g)];
    assert.equal(planFills.length, 2);
    const [upper, lower] = planFills.sort((a, b) => Number(a[0].match(/ y="([^"]+)"/)![1]) - Number(b[0].match(/ y="([^"]+)"/)![1]));
    assert.equal(upper[1], direction === "long" ? "#26A69A" : "#F23645");
    assert.equal(lower[1], direction === "long" ? "#F23645" : "#26A69A");
    assert.doesNotMatch(upper[0] + lower[0], /stroke="/);
    assert.match(svg, /fill="#abcdef" fill-opacity="0\.18"[^>]*stroke="#abcdef"[^>]*stroke-opacity="0\.4"/);
    for (const color of Object.values(trade.colors)) {
      assert.equal([...svg.matchAll(new RegExp(`<line [^>]*x2="1100"[^>]*stroke="${color}" stroke-width="1"`, "g"))].length, 1);
    }
  }
});

test("dark role overrides retain their color on a readable backing", () => {
  const svg = render([], [{ ...span, type:"level", role:"B", style:"solid", price:103, color:"blue" }]);
  const label = svg.match(/<g data-line-label=""[^>]*>([\s\S]*?)<\/g>/)?.[1] ?? "";
  assert.match(label, /<rect [^>]*fill="#ffffff"/i);
  assert.match(label, /<text [^>]*fill="blue"[^>]*font-size="12"[^>]*>B — цель 103/);
});

test("a note of wide letters remains inside its card", async () => {
  const note = { ...base, type: "note", time: candles[3].time, price: 105, text: "W".repeat(64) } as const;
  const svg = render([], [note]);
  const card = svg.match(/<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)" rx="[^"]+"/);
  assert.ok(card);
  const [, x, y, width, height] = card.map(Number);
  assert.ok(width <= 220);
  const beside = { left: Math.ceil(x + width + 1), top: Math.ceil(y), width: 75, height: Math.floor(height) };
  const pixelsBeside = (svg: string) => sharp(chartPng(svg)).extract(beside).raw().toBuffer();
  assert.deepEqual(await pixelsBeside(svg), await pixelsBeside(render()));
});

test("a note near the right edge leaves the entry label visible regardless of drawing order", () => {
  const note = { ...base, type: "note", time: candles.at(-1)!.time, price: 105,
    text: "Test the placement of this note beside the entry label" } as const;
  const level = { ...span, end_time: undefined, type: "level", price: 105, style: "solid", role: "A", direction: "short", label: "A" } as const;
  for (const items of [[note, level], [level, note]]) {
    const svg = render([], items);
    const tag = svg.match(/<text [^>]*y="([^"]+)"[^>]*>A — вход SHORT[^<]*<\/text>/);
    const box = svg.match(/<rect x="[^"]+" y="([^"]+)" width="[^"]+" height="([^"]+)" rx="/);
    assert.ok(tag && box);
    const baseline = Number(tag[1]), top = Number(box[1]), bottom = top + Number(box[2]);
    assert.ok(bottom < baseline - 12 || top > baseline + 2, "note covers the right-edge entry label");
  }
});

test("notes wrap text at the selected candle and suppress anchors outside the visible window", async () => {
  const note = { ...base, type: "note", time: candles[6].time, price: 105,
    text: "First <&> line\nWait for price to return to the level before the next bar closes" } as const;
  const plain = await plot(render());
  const svg = render([], [note]);
  assert.match(svg, /First &lt;&amp;&gt; line<\/text>/);
  assert.doesNotMatch(svg, /Wait for price to return to the level before the next bar closes/);
  assert.match(svg, /closes<\/text>/);
  assert.notDeepEqual(await plot(svg), plain);
  assert.notDeepEqual(await plot(render([], [{ ...note, time: candles[11].time, price: 108 }])), await plot(svg));
  for (const hidden of [{ ...note, time: start - 10 }, { ...note, price: 20000 }]) {
    assert.deepEqual(await plot(render([], [hidden])), plain);
  }
});

test("clean snapshot layers isolate Claude, active engine and historical formations", () => {
  const level = { ...span, type: "level", style: "solid", price: 101, color: "#ff00ff" } as const;
  const pivot = elements.at(-1)!;
  const show = (layers?: "claude"|"engine"|"all", historical=false) =>
    snapshotSvg("NAS100","H4",candles,[elements[0],pivot],[level],layers,historical);
  const paBand = /<rect [^>]*fill="#e2bd75"[^>]*fill-opacity=/;
  assert.match(show(), /stroke="#ff00ff"/);
  assert.doesNotMatch(show(), paBand);
  assert.doesNotMatch(show("engine"), /#ff00ff/);
  assert.match(show("all"), paBand);
  assert.doesNotMatch(show("all"), /<path [^>]*fill="#78869b"/);
  assert.match(show("all",true), /<path [^>]*fill="#78869b"/);
});

test("NAS100 D1 snapshot keeps a verbatim zone label inside the zone and trade labels clear of the thesis", async () => {
  const {readFileSync} = await import("node:fs");
  const recorded = JSON.parse(readFileSync("tests/fixtures/htf-NAS100.json","utf8")).data.D1.candles.slice(-30);
  const daily = recorded.map((c: {time:string;open:{bid:number};high:{bid:number};low:{bid:number};close:{bid:number};is_closed:boolean})=>({
    time:Date.parse(c.time)/1000,open:c.open.bid,high:c.high.bid,low:c.low.bid,close:c.close.bid,is_closed:c.is_closed,
  }));
  const uc = daily.at(-4), price = uc.close;
  const plan = { ...base, timeframe:"D1", type:"trade_plan", time:uc.time, entry:price, stop:price+5,target:price-6,
    rr:1.2,direction:"short",thesis:"Reaction at prior high" } as const;
  const zone = { ...span, timeframe:"D1", type:"zone",kind:"SNR", start_time:daily[0].time,end_time:daily.at(-2).time,
    label:"Resistance",top:price+2,bottom:price-2 } as const;
  const svg = snapshotSvg("NAS100","D1",daily,[],[plan,zone]);
  const thesis = svg.match(/<g data-thesis-card="">([\s\S]*?)<\/g>/)?.[1] ?? "";
  assert.match(thesis,/Reaction at prior high/);
  const tagGroup = [...svg.matchAll(/<g data-line-label=""[^>]*>([\s\S]*?)<\/g>/g)];
  assert.equal(tagGroup.length,3);
  const zoneGroup = svg.match(/<g data-zone-label=""[^>]*>([\s\S]*?)<\/g>/)?.[1] ?? "";
  assert.match(zoneGroup, /fill="#D1D4DC"[^>]*>Resistance<\/text>/);
  assert.match(zoneGroup, /font-size="9"[^>]*>D1</);
  for (const [,group] of tagGroup) {
    assert.match(group,/font-size="9"[^>]*>D1</);
    assert.doesNotMatch(group,/Reaction at prior high/);
  }
  // Bound the actual rasterized ink, including the TF badge and any text outside the nominal background.
  const boxes = await Promise.all([thesis,...tagGroup.map(([,group]) => group),zoneGroup].map(async group => {
    const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="640"><g font-family="Noto Sans">${group}</g></svg>`;
    const {data,info} = await sharp(chartPng(overlay)).extractChannel("alpha").raw().toBuffer({resolveWithObject:true});
    let left=info.width, top=info.height, right=-1, bottom=-1;
    for (let y=0;y<info.height;y++) for (let x=0;x<info.width;x++) {
      if (data[y*info.width+x] === 0) continue;
      left=Math.min(left,x); right=Math.max(right,x);
      top=Math.min(top,y); bottom=Math.max(bottom,y);
    }
    assert.ok(right>=left && bottom>=top);
    return [left,top,right-left+1,bottom-top+1];
  }));
  for (const [i,[x,y,w,h]] of boxes.entries()) {
    if (i === boxes.length - 1) assert.ok(x >= 32 && x < 100 && x + w < 885, "zone label starts inside the left edge of the zone");
    else assert.ok(x>=885 && x+w<=1100,"trade label or thesis lies in the right-hand gutter");
    for(const [nextX,nextY,nextW,nextH] of boxes.slice(i+1)) {
      assert.ok(x+w<=nextX || nextX+nextW<=x || y+h<=nextY || nextY+nextH<=y,"label boxes overlap");
    }
  }
  assert.match(svg,/data-leader=/);
  assert.equal((await sharp(chartPng(svg)).metadata()).width,1200);
});

test("a narrow zone on the last bar keeps its entire label when entry is at the same price", () => {
  const bars = Array.from({length:80}, (_,i)=>({...candles[i % candles.length],time:start+14400*i}));
  const time = bars.at(-1)!.time;
  const zone = {...base, type:"zone", kind:"SNR", label:"Зона входа", start_time:time, top:105.04, bottom:104.96} as const;
  const plan = {...base, type:"trade_plan", time, entry:105, stop:109, target:100, direction:"short", rr:1.25, thesis:"Test"} as const;
  const svg = snapshotSvg("NAS100","H4",bars,[],[zone,plan]);
  const boxes = (name:string) => [...svg.matchAll(new RegExp('<g data-'+name+'=""><rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"','g'))]
    .map(m=>m.slice(1).map(Number));
  const zoneBoxes = boxes("zone-label"), lineBoxes = boxes("line-label");
  assert.equal(zoneBoxes.length,1);
  assert.equal(lineBoxes.length,3);
  const [x,y,w,h] = zoneBoxes[0];
  for (const [lx,ly,lw,lh] of lineBoxes)
    assert.ok(lx+lw <= x || lx >= x+w || ly+lh <= y || ly >= y+h, "line label obscures zone text");
});

test("cross-timeframe point appears on the bar which contains its UTC timestamp", () => {
  const point = { ...base, timeframe:"D1", type:"point",kind:"A", price:105,label:"anchor" } as const;
  const atOpen = snapshotSvg("NAS100","H4",candles,[],[{...point,time:candles[2].time}]);
  const inside = snapshotSvg("NAS100","H4",candles,[],[{...point,time:start,anchor_time:candles[2].time+3599}]);
  assert.match(inside,/anchor/);
  assert.equal(inside,atOpen);
});
