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
  let drawings: Record<string, unknown>[] = [
    level,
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
  await page.goto("/");
  const toggle = page.getByRole("checkbox", { name: "Claude", exact: true });
  await expect(toggle).toBeChecked();
  await expect.poll(() => pinkLine(page)).not.toBeNull();
  const painted = await page.evaluate(() => [...window.paintedLabels].join("\n"));
  for (const label of ["Resistance", "Session", "0.5", "Swing", "Hold the prior low.", "RR 2", "A — вход LONG 31 000", "B — цель 31 200", "C — стоп 30 900", "Заметка", "свечи."]) expect(painted).toContain(label);
  const positions = await page.evaluate(() => window.labelPositions);
  const levelText = Object.keys(positions).find(text => text.includes("Pivot") && text.includes("30 700"))!;
  const {x, width} = positions[levelText];
  expect(x + width).toBeCloseTo((await pinkLine(page))!.max, -1);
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
  const summary = page.locator("summary").filter({ hasText: "Claude" });
  await summary.click();
  const list = summary.locator("..");
  for (const label of ["Resistance", "Session", "0.5", "Swing", "Hold the prior low.", "RR 2"]) await expect(list).toContainText(label);
  await toggle.uncheck();
  await expect.poll(() => pinkLine(page)).toBeNull();
  await toggle.check();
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

test("clear confirms the active scope, keeps credentials private and discards stale polls", async ({ page }) => {
  const token = "x".repeat(43);
  const level = { ...common, id: "l", type: "level", start_time: start, price: 30700, style: "solid", label: "Pivot" };
  const deletes: {query:string; auth:string|undefined}[] = [];
  let cleared = false;
  let holdPolls = false;
  let holdingPoll = false;
  let releasePoll!: () => void;
  const pendingPoll = new Promise<void>(done => { releasePoll = done; });
  await page.route("**/api/drawings?**", async route => {
    const request = route.request();
    if (request.method() === "DELETE") {
      deletes.push({query:new URL(request.url()).search, auth:request.headers().authorization});
      if (request.headers().authorization !== "Bearer " + token) return route.fulfill({ status: 401 });
      cleared = true;
      return route.fulfill({ json: {symbol:"NAS100", timeframe:"H4", layer:"claude", deleted_ids:["l"]} });
    }
    const drawings = cleared ? [] : [level];
    if (holdPolls) {
      holdingPoll = true;
      await pendingPoll;
    }
    return route.fulfill({json:{drawings}});
  });
  await page.route("**/api/candles?**", route => route.fulfill({json:history}));
  const requests: string[] = [];
  page.on("request", request => requests.push(request.url()));
  await page.goto("/chart?symbol=NAS100&tf=H4&layer=claude");
  const summary = page.getByText("Разметка Claude · 1");
  await expect(summary).toBeVisible();
  holdPolls = true;
  const clear = page.getByRole("button", {name:"Удалить рисунки Claude", exact:true});
  await clear.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("NAS100 · H4");
  const password = dialog.getByLabel("Токен или URL коннектора MCP");
  await expect(password).toHaveAttribute("type","password");
  await password.fill(token);
  await dialog.getByRole("button", {name:"Отмена"}).click();
  await expect(dialog).toBeHidden();
  expect(deletes).toEqual([]);
  await clear.click();
  await expect(password).toHaveValue("");
  await password.fill("y".repeat(43));
  await dialog.getByRole("button", {name:"Удалить", exact:true}).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(summary).toBeVisible();
  await password.fill("https://capitalive.vercel.app/mcp/" + token);
  await expect.poll(() => holdingPoll, {timeout:10000}).toBe(true);
  await dialog.getByRole("button", {name:"Удалить", exact:true}).click();
  await expect(dialog).toBeHidden();
  await expect(summary).toBeHidden({timeout:1000});
  const staleResponse = page.waitForResponse(response => response.url().includes("/api/drawings?") && response.request().method() === "GET");
  releasePoll();
  await (await staleResponse).finished();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(summary).toBeHidden();
  await expect(page.getByRole("status").filter({hasText:"удалены"})).toContainText("NAS100 · H4");
  expect(deletes).toEqual(["y".repeat(43),token].map(value=>({query:"?symbol=NAS100&timeframe=H4",auth:"Bearer "+value})));
  expect(requests.some(url=>url.includes(token))).toBe(false);
  expect(await page.evaluate(() => JSON.stringify([localStorage,sessionStorage]))).not.toContain(token);
});
