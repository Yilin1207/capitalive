import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { CandleResponse } from "../../lib/candle-data";

declare global {
  interface Window {
    paintedLabels: Set<string>;
    labelPositions: Record<string, { x: number; y: number; width: number }>;
  }
}

const history: CandleResponse = JSON.parse(readFileSync("tests/fixtures/capital-NAS100-h4.json", "utf8"));
const start = Date.parse(history.candles[80].time) / 1000;
const end = Date.parse(history.candles[160].time) / 1000;
const common = { symbol: "NAS100", timeframe: "H4", layer: "claude" };

async function pinkLine(page: Page) {
  return page.locator(".chart-canvas canvas").evaluateAll(elements => {
    for (const element of elements) {
      const canvas = element as HTMLCanvasElement;
      if (!canvas.width || !canvas.height) continue;
      const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      let min = canvas.width, max = -1;
      for (let offset = 0; offset < pixels.length; offset += 4) {
        if (pixels[offset] > 220 && pixels[offset + 1] < 55 && pixels[offset + 2] > 220) {
          const x = (offset / 4) % canvas.width;
          min = Math.min(min, x);
          max = Math.max(max, x);
        }
      }
      if (max >= 0) return { min, max };
    }
    return null;
  });
}

test("Claude annotations follow the candle pane and refresh independently for each instrument and timeframe", async ({ page }) => {
  const noteText = "Заметка про реакцию цены и продолжение движения после закрытия свечи.";
  const level = { ...common, id: "l", type: "level", start_time: start, end_time: end, price: 30700, color: "#ff00ff", style: "dashed", label: "Pivot" };
  const lateZone = "Зона входа на последней свече у уровня торгового плана";
  let drawings: Record<string, unknown>[] = [
    level,
    { ...common, id: "late", type: "zone", start_time: Date.parse(history.candles.at(-1)!.time)/1000,
      top: 31000.1, bottom: 30999.9, kind: "SNR", label: lateZone },
    { ...common, id: "z", type: "zone", start_time: start, end_time: end, top: 31080, bottom: 31030, kind: "SNR", label: "Resistance" },
    { ...common, id: "d", type: "dr", start_time: start, end_time: end, high: 31080, low: 31000, eq: 31040, label: "Session" },
    { ...common, id: "m", type: "point", time: start, price: 31000, kind: "fractal_low", label: "Swing" },
    { ...common, id: "t", type: "trade_plan", time: end, entry: 31000, stop: 30900, target: 31200, rr: 2, direction: "long", thesis: "Hold the prior low." },
    { ...common, id: "n", type: "note", time: start, price: 31000, text: noteText },
  ];
  const requests: string[] = [];
  await page.addInitScript(() => {
    const labels = new Set<string>();
    Object.defineProperty(window, "paintedLabels", { value: labels });
    window.labelPositions = {};
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      if (this.canvas.closest(".chart-canvas")) {
        labels.add(args[0]);
        window.labelPositions[args[0]] = { x: args[1], y: args[2], width: this.measureText(args[0]).width };
      }
      fillText.apply(this, args);
    };
  });
  await page.route("**/api/drawings?**", route => {
    const query = new URL(route.request().url()).searchParams;
    requests.push(query.toString());
    return route.fulfill({ json: { drawings: drawings.filter(d => d.symbol === query.get("symbol") && d.timeframe === query.get("timeframe")) } });
  });
  await page.route("**/api/candles?**", route => {
    const query = new URL(route.request().url()).searchParams;
    const fixture = "tests/fixtures/capital-" + query.get("symbol") + "-" + query.get("timeframe")!.toLowerCase() + ".json";
    return route.fulfill({ body: readFileSync(fixture), contentType: "application/json" });
  });
  await page.route("**/api/chart-elements?**", route => route.fulfill({json:{elements:[]}}));
  await page.goto("/");
  const clean = page.getByRole("button", {name:"Claude",exact:true});
  await expect(clean).toHaveAttribute("aria-pressed","true");
  await expect.poll(() => pinkLine(page)).not.toBeNull();
  const painted = await page.evaluate(() => [...window.paintedLabels].join("\n"));
  for (const label of ["Resistance", "Session", "0.5", "Swing", "Hold the prior low.", "RR 2", "A — вход LONG 31 000", "B — цель 31 200", "C — стоп 30 900", "Заметка", "свечи."]) expect(painted).toContain(label);
  const positions = await page.evaluate(() => window.labelPositions);
  const entry = positions["A — вход LONG 31 000"], zone = positions[lateZone];
  expect(zone.x + zone.width).toBeGreaterThan(entry.x);
  expect(Math.abs(zone.y - entry.y)).toBeGreaterThanOrEqual(15);
  // A zone caption stays attached to its band, left of the price gutter.
  expect(positions.Resistance.x).toBeLessThan((await pinkLine(page))!.max * 0.6);
  const levelText = Object.keys(positions).find(text => text.includes("Pivot") && text.includes("30 700"))!;
  const {x, width} = positions[levelText];
  expect((await pinkLine(page))!.max - x - width).toBeLessThan(40);
  const noteLines = Object.entries(positions).filter(([text]) => noteText.includes(text) && text.length > 5);
  expect(noteLines.length).toBeGreaterThan(1);
  expect(noteLines.every(([,label]) => label.width < 220)).toBe(true);
  const [, marker] = Object.entries(positions).find(([text]) => text.includes("Swing"))!;
  for (const [, label] of noteLines) {
    expect(label.x + label.width + 8 < marker.x || marker.x + marker.width + 8 < label.x ||
      label.y + 8 < marker.y - 11 || marker.y + 4 < label.y - 12).toBe(true);
  }
  const wide = (await pinkLine(page))!;
  await page.setViewportSize({ width: 800, height: 900 });
  await expect.poll(async () => (await pinkLine(page))?.max ?? Infinity).toBeLessThan(wide.max - 50);
  await page.getByRole("button",{name:"Весь диапазон"}).click();
  const summary = page.locator("summary").filter({ hasText: "Claude" });
  await summary.click();
  const list = summary.locator("..");
  for (const label of ["Resistance", "Session", "0.5", "Swing", "Hold the prior low.", "RR 2"]) await expect(list).toContainText(label);
  await page.getByRole("button", {name:"Движок",exact:true}).click();
  await expect.poll(() => pinkLine(page)).toBeNull();
  await clean.click();
  await expect.poll(() => pinkLine(page)).not.toBeNull();
  drawings = [{ ...level, label: "Updated", price: 30950 }];
  await expect(summary).toContainText("1", { timeout: 12_000 });
  if (await list.getAttribute("open") === null) await summary.click();
  await expect(list).toContainText("Updated");
  await page.getByRole("button", { name: "MN1", exact: true }).click();
  await page.getByLabel("Инструмент").selectOption("EURUSD");
  await expect.poll(() => requests).toContain("symbol=EURUSD&timeframe=MN1");
  await expect.poll(() => pinkLine(page)).toBeNull();
  await page.getByLabel("Инструмент").selectOption("NAS100");
  await page.getByRole("button", { name: "H4", exact: true }).click();
  await expect.poll(() => pinkLine(page)).not.toBeNull();
  drawings = [];
  await expect.poll(() => pinkLine(page), { timeout: 12_000 }).toBeNull();
});

test("a panned plan moves its thesis above the candles and remains selectable", async ({ page }) => {
  const thesis = "Hold the prior low while the session remains open.";
  const plan = { ...common, id: "plan", type: "trade_plan", time: start, entry: 31000, stop: 30900, target: 31200, rr: 2, direction: "long", thesis };
  await page.route("**/api/candles?**", route => route.fulfill({ json: history }));
  await page.route("**/api/drawings?**", route => route.fulfill({ json: { drawings: [plan] } }));
  await page.goto("/chart?symbol=NAS100&tf=H4&layers=claude");
  await expect(page.locator(".chart-note").first()).toContainText("240 свечей");
  await expect(page.locator(".claude-list summary")).toContainText("1");
  const card = page.locator(".chart-theses").getByRole("button", { name: /Тезис/ });
  await expect(card).toHaveCount(0);
  const pane = page.locator(".chart-canvas");
  await pane.scrollIntoViewIfNeeded();
  const initial = (await pane.boundingBox())!;
  const x = initial.x + initial.width * 0.30, y = initial.y + initial.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + initial.width * 0.35, y, { steps: 12 });
  await page.mouse.up();
  await expect(card).toContainText(thesis);
  const bounds = (await card.boundingBox())!;
  expect(bounds.y + bounds.height).toBeLessThanOrEqual((await pane.boundingBox())!.y);
  await card.click();
  await expect(card).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-drawing-id="plan"] button')).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Весь диапазон" }).click();
  await expect(card).toHaveCount(0);
});

test("owner deletes a D1 drawing from W1 and controls clears by anchor or by asset", async ({page}) => {
  const frames = JSON.parse(readFileSync("tests/fixtures/htf-NAS100.json", "utf8")).data as Record<string,CandleResponse>;
  const bar = frames.D1.candles.at(-9)!;
  const token = "t".repeat(43);
  const created = {...common, symbol:"NAS100", timeframe:"D1", anchor_timeframe:"D1", type:"level", id:"0f6b46b5-6115-4960-bf49-8aef118bdcd9",
    start_time:Date.parse(bar.time)/1000, price:bar.close.bid!, style:"solid", color:"#ff00ff",label:"D1 owner level"};
  const limited = {...created, id:"b71c8f11-10df-4c59-a425-5ba3607d2ead", visible_on:["D1"], label:"D1 only",color:"gray"};
  const h4 = {...created,id:"f4d38d83-6015-4d41-9280-e070054732ac",timeframe:"H4",anchor_timeframe:"H4",label:"H4 survivor",color:"blue",price:created.price*1.03};
  const other = {...created,id:"f1c68af1-22ee-47a4-9d9c-7f243f6af09f",symbol:"EU50"};
  let store:(typeof created & {visible_on?:string[]})[] = [created,limited,h4,other];
  const deletes:string[] = [], observedUrls:string[] = [];
  let ownerChecks = 0;
  let release!:()=>void, delayNextRead = false, held = false;
  const gate = new Promise<void>(resolve=>{release=resolve});
  page.on("request", req=>observedUrls.push(req.url()));
  await page.route("**/api/candles?**", route => route.fulfill({json:frames[new URL(route.request().url()).searchParams.get("timeframe")!]}));
  await page.route("**/api/drawings?**", async route => {
    const req=route.request(), params=new URL(req.url()).searchParams, authorized=req.headers().authorization==="Bearer "+token;
    if(params.has("owner")) {
      ownerChecks++;
      return route.fulfill({status:authorized?200:401,json:{owner:authorized}});
    }
    const symbol=params.get("symbol"), tf=params.get("timeframe");
    if(req.method()==="DELETE") {
      if(!authorized) return route.fulfill({status:401});
      deletes.push(params.toString());
      const ids=store.filter(d=>d.symbol===symbol && (params.has("id") ? params.get("id")===d.id : tf ? d.anchor_timeframe===tf : params.get("scope")==="asset")).map(d=>d.id);
      store=store.filter(d=>!ids.includes(d.id));
      return route.fulfill({json:{symbol,deleted_ids:ids}});
    }
    const drawings=store.filter(d=>d.symbol===symbol && (!tf || !d.visible_on || d.visible_on.includes(tf)));
    if(delayNextRead) {held=true; delayNextRead=false; await gate;}
    return route.fulfill({json:{drawings}});
  });

  await page.goto("/chart?symbol=NAS100&tf=D1&layers=claude");
  await expect(page.locator(".claude-list summary")).toContainText("3");
  await expect(page.getByRole("button",{name:"Удалить рисунки Claude"})).toHaveCount(0);
  await expect.poll(()=>pinkLine(page)).not.toBeNull();
  await page.getByRole("button",{name:"Режим владельца",exact:true}).click();
  const dialog=page.getByRole("dialog");
  const field=dialog.getByLabel("Токен или URL коннектора MCP");
  await field.fill("q".repeat(43));
  await dialog.getByRole("button",{name:"Войти",exact:true}).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await field.fill("https://capitalive.vercel.app/mcp/"+token);
  await dialog.getByRole("button",{name:"Войти",exact:true}).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.getByRole("button",{name:"Выйти",exact:true})).toBeVisible();
  expect(ownerChecks).toBeGreaterThanOrEqual(3);
  for(const tf of ["H4","W1"]) {
    const scopeLoaded = (path:string) => page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === path && url.searchParams.get("symbol") === "NAS100" &&
        url.searchParams.get("timeframe") === tf && response.status() === 200;
    });
    await Promise.all([scopeLoaded("/api/candles"), scopeLoaded("/api/drawings"),
      page.getByRole("button",{name:tf,exact:true}).click()]);
    await expect(page.locator(".ohlc strong")).toHaveText("NAS100 · " + tf + " · BID");
    await expect(page.locator(".chart-note").first()).toContainText(frames[tf].candles.length + " свечей");
    await expect(page.locator(".claude-list summary")).toContainText("2");
    const opening = frames[tf].candles.filter(c=>c.time <= bar.time).at(-1)!.time;
    // The lightweight-charts canvas is redrawn on its own animation frame after React commits.
    // Re-read the raster each time: the old H4 x coordinate corresponds to a different week on W1.
    await expect.poll(async () => {
      const line = await pinkLine(page);
      const pane = await page.locator(".chart-canvas").boundingBox();
      if (!line || !pane) return "";
      await page.mouse.move(pane.x + line.min + 0.5,pane.y + pane.height / 2);
      return page.locator(".chart-info").innerText();
    }).toContain(opening.replace("T"," ").replace(".000Z"," UTC"));
    await expect(page.locator('[data-drawing-id="'+created.id+'"] small')).toContainText("D1");
    await expect(page.locator('[data-drawing-id="'+limited.id+'"]')).toHaveCount(0);
  }
  const canvas=page.locator(".chart-canvas");
  const at=await canvas.locator("canvas").evaluateAll(els=>{
    for(const element of els){
      const c=element as HTMLCanvasElement, rect=c.getBoundingClientRect();
      if(!c.width||!c.height) continue;
      const rgba=c.getContext("2d")!.getImageData(0,0,c.width,c.height).data;
      for(let y=0;y<c.height;y++){
        const xs:number[]=[];
        for(let x=0;x<c.width;x++){const i=(y*c.width+x)*4;if(rgba[i]>230&&rgba[i+1]<28&&rgba[i+2]>230)xs.push(x);}
        if(xs.length>45) return {x:rect.left+xs[8]*rect.width/c.width,y:rect.top+y*rect.height/c.height};
      }
    }
    return null;
  });
  expect(at,"W1 must render the saved D1 price level").toBeTruthy();
  await page.mouse.click(at!.x,at!.y);
  await expect(page.locator('[data-drawing-id="'+created.id+'"] button')).toHaveAttribute("aria-pressed","true");
  const cross=page.getByRole("button",{name:"Удалить выбранный рисунок",exact:true});
  await expect(cross).toBeVisible();
  delayNextRead=true;
  await expect.poll(()=>held,{timeout:8000}).toBe(true);
  await page.keyboard.press("Delete");
  await expect(page.locator(".claude-list summary")).toContainText("1");
  release();
  await expect(cross).toHaveCount(0);
  for(const tf of ["H4","D1"]){
    await page.getByRole("button",{name:tf,exact:true}).click();
    await expect(page.locator(".claude-list summary")).toContainText(tf==="D1"?"2":"1");
    await expect(page.locator('[data-drawing-id="'+created.id+'"]')).toHaveCount(0);
  }
  const clear=page.getByRole("button",{name:"Удалить рисунки Claude",exact:true});
  await clear.click();
  await expect(dialog.getByLabel("Этот ТФ")).toBeChecked();
  await dialog.getByRole("button",{name:"Отмена"}).click();
  expect(deletes).toHaveLength(1);
  await clear.click(); await dialog.getByRole("button",{name:"Удалить",exact:true}).click();
  await expect(page.locator(".claude-list summary")).toContainText("1");
  await expect(page.locator('[data-drawing-id="'+h4.id+'"]')).toHaveCount(1);
  await clear.click(); await dialog.getByLabel("Весь актив").check(); await dialog.getByRole("button",{name:"Удалить",exact:true}).click();
  await expect(page.locator(".claude-list summary")).toHaveCount(0);
  expect(deletes).toEqual(["symbol=NAS100&id="+created.id,"symbol=NAS100&timeframe=D1","symbol=NAS100&scope=asset"]);
  expect(store.map(d=>d.id)).toEqual([other.id]);
  await page.getByRole("button",{name:"Выйти",exact:true}).click();
  await expect(clear).toHaveCount(0);
  expect(await page.evaluate(()=>Object.values(localStorage))).not.toContain(token);
  expect(observedUrls.some(href=>href.includes(token))).toBe(false);
});
