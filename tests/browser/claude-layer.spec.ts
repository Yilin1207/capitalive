import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { CandleResponse } from "../../lib/candle-data";

declare global { interface Window { paintedLabels: Set<string> } }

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
  const level = { ...common, id: "l", type: "level", start_time: start, end_time: end, price: 30700, color: "#ff00ff", style: "dashed", label: "Pivot" };
  let drawings: Record<string, unknown>[] = [
    level,
    { ...common, id: "z", type: "zone", start_time: start, end_time: end, top: 31080, bottom: 31030, kind: "SNR", label: "Resistance" },
    { ...common, id: "d", type: "dr", start_time: start, end_time: end, high: 31080, low: 31000, eq: 31040, label: "Session" },
    { ...common, id: "m", type: "point", time: start, price: 31000, kind: "fractal_low", label: "Swing" },
    { ...common, id: "t", type: "trade_plan", time: end, entry: 31000, stop: 30900, target: 31200, rr: 2, direction: "long", thesis: "Hold the prior low." },
  ];
  const requests: string[] = [];
  await page.addInitScript(() => {
    const labels = new Set<string>();
    Object.defineProperty(window, "paintedLabels", { value: labels });
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      if (this.canvas.closest(".chart-canvas")) labels.add(args[0]);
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
  for (const label of ["Resistance", "Session", "0.5", "Swing", "Hold the prior low.", "RR 2"]) expect(painted).toContain(label);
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
