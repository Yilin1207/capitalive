import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

async function canvasColors(page: Page) {
  return page.locator(".chart-canvas canvas").evaluateAll(elements => {
    const counts = { background: 0, rising: 0, falling: 0, amber: 0, grid: 0, badge: 0, rightMargin: -1 };
    for (const element of elements) {
      const canvas = element as HTMLCanvasElement;
      if (canvas.height < 150 || canvas.width === 0) continue;
      const axis = canvas.width < 200;
      const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
      let lastCandleX = -1;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] !== 255) continue;
        const rgb = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        if (axis) {
          if (rgb === 0x26a69a) counts.badge++;
        } else {
          if (rgb === 0x16171b) counts.background++;
          if (rgb === 0x26a69a) counts.rising++;
          if (rgb === 0xf23645) counts.falling++;
          if (rgb === 0xeebc61) counts.amber++;
          if (rgb === 0x303136) counts.grid++;
          // Vertical runs distinguish the most recent candle from the horizontal price line.
          if ((rgb === 0x26a69a || rgb === 0xf23645) && i >= 8 * canvas.width &&
              [1, 2].every(dy => {
                const j = i - 4 * canvas.width * dy;
                return data[j] === data[i] && data[j+1] === data[i+1] && data[j+2] === data[i+2];
              })) lastCandleX = Math.max(lastCandleX, (i / 4) % canvas.width);
        }
      }
      if (lastCandleX >= 0) counts.rightMargin = 1 - (lastCandleX + 1) / canvas.width;
    }
    return counts;
  });
}

test("the candle pane and last-price badge keep the chart palette with either grid setting", async ({ page }) => {
  await page.route("**/api/candles?**", route => route.fulfill({ path: "tests/fixtures/capital-NAS100-h4.json", contentType: "application/json" }));
  await page.route("**/api/drawings?**", route => route.fulfill({ json: { drawings: [] } }));
  await page.route("**/api/chart-elements?**", route => route.fulfill({ json: { elements: [] } }));
  await page.goto("/chart?symbol=NAS100&tf=H4");
  await expect(page.locator(".chart-note").first()).toContainText("240 свечей");
  await expect.poll(async () => (await canvasColors(page)).background).toBeGreaterThan(100_000);
  const off = await canvasColors(page);
  expect(off.rising).toBeGreaterThan(100);
  expect(off.falling).toBeGreaterThan(100);
  expect(off.badge).toBeGreaterThan(100);
  expect(off.amber).toBe(0);
  expect(off.grid).toBe(0);
  expect(off.rightMargin).toBeGreaterThan(0.18);
  expect(off.rightMargin).toBeLessThan(0.22);

  await page.evaluate(() => history.pushState(null, "", "?symbol=NAS100&tf=H4&grid=true"));
  await expect.poll(async () => (await canvasColors(page)).grid).toBeGreaterThan(500);
  await page.getByRole("button", { name: "Все", exact: true }).click();
  await expect(page).toHaveURL(/grid=true/);
  await expect.poll(async () => (await canvasColors(page)).grid).toBeGreaterThan(500);
  await page.goBack();
  await page.goBack();
  await expect.poll(async () => (await canvasColors(page)).grid).toBe(0);
  await page.setViewportSize({ width: 800, height: 900 });
  await page.getByRole("button", { name: "Весь диапазон" }).click();
  await expect.poll(async () => (await canvasColors(page)).rightMargin).toBeGreaterThan(0.18);
  expect((await canvasColors(page)).rightMargin).toBeLessThan(0.22);
});

async function dragPriceAxis(page: Page) {
  const box = (await page.locator(".chart-canvas").boundingBox())!;
  const x = box.x + box.width - 22;
  await page.mouse.move(x, box.y + box.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height * 0.75, { steps: 10 });
  await page.mouse.up();
}

for (const path of ["/", "/chart"]) {
  test(`switching instruments fits candles after manual price scaling on ${path}`, async ({ page }) => {
    const eur = JSON.parse(readFileSync("tests/fixtures/htf-EURUSD.json", "utf8")).data.H4;
    await page.route("**/api/drawings?**", route => route.fulfill({ json: { drawings: [] } }));
    await page.route("**/api/candles?**", route => {
      const symbol = new URL(route.request().url()).searchParams.get("symbol");
      return symbol === "EURUSD" ? route.fulfill({ json: eur }) :
        route.fulfill({ path: "tests/fixtures/capital-NAS100-h4.json", contentType: "application/json" });
    });
    await page.goto(path);
    const select = page.locator(".chart-panel .controls select").first();
    await expect.poll(async () => (await canvasColors(page)).rising).toBeGreaterThan(100);
    for (const symbol of ["EURUSD", "NAS100"]) {
      await dragPriceAxis(page);
      await select.selectOption(symbol);
      await expect(page.locator(".ohlc strong")).toHaveText(`${symbol} · H4 · BID`);
      await expect(page.locator(".ohlc b").last()).toHaveText(symbol === "EURUSD" ? /^1\./ : /^\d{2},/);
      await expect.poll(async () => (await canvasColors(page)).rising).toBeGreaterThan(100);
      await expect.poll(async () => (await canvasColors(page)).falling).toBeGreaterThan(100);
    }
    const baseline = (await canvasColors(page)).rising;
    await dragPriceAxis(page);
    await expect.poll(async () => (await canvasColors(page)).rising).toBeLessThan(baseline * 0.9);
    await page.getByRole("button", { name: "Весь диапазон", exact: true }).click();
    await expect.poll(async () => (await canvasColors(page)).rising).toBeGreaterThan(baseline * 0.95);
  });
}

test("a chart link loads its requested scope first and follows changes to the query", async ({ page }) => {
  const candleRequests: string[] = [];
  const drawingRequests: string[] = [];
  const engineRequests: string[] = [];
  await page.route("**/api/chart-elements?**", route => {
    engineRequests.push(new URL(route.request().url()).search);
    return route.fulfill({json:{elements:[]}});
  });
  await page.route("**/api/candles?**", route => {
    const params = new URL(route.request().url()).searchParams;
    const scope = params.get("symbol") + "-" + params.get("timeframe")?.toLowerCase();
    candleRequests.push(scope);
    return route.fulfill({ path: "tests/fixtures/capital-" + scope + ".json", contentType: "application/json" });
  });
  await page.route("**/api/drawings?**", route => {
    const params = new URL(route.request().url()).searchParams;
    drawingRequests.push(params.get("symbol") + "-" + params.get("timeframe"));
    return route.fulfill({ json: { drawings: [] } });
  });

  const response = await page.goto("/chart?symbol=EURUSD&tf=MN1&layer=claude");
  expect(response?.status()).toBe(200);
  await expect(page.locator(".ohlc strong")).toHaveText("EURUSD · MN1 · BID");
  await expect(page.getByRole("button", { name: "Claude", exact: true })).toHaveAttribute("aria-pressed","true");
  expect(engineRequests).toEqual([]);
  await expect(page.locator(".chart-note").first()).toContainText("60 свечей");
  await expect.poll(() => drawingRequests[0]).toBe("EURUSD-MN1");
  expect(candleRequests[0]).toBe("EURUSD-mn1");

  await page.evaluate(() => history.pushState(null, "", "?symbol=NAS100&tf=H4&layer=claude"));
  await expect(page.locator(".ohlc strong")).toHaveText("NAS100 · H4 · BID");
  await expect.poll(() => drawingRequests.at(-1)).toBe("NAS100-H4");
  await expect.poll(() => candleRequests.at(-1)).toBe("NAS100-h4");

  await page.getByRole("button", {name:"Все", exact:true}).click();
  await expect(page).toHaveURL(/layers=all/);
  await expect(page.getByLabel("Неактивные")).not.toBeChecked();
  await expect.poll(() => engineRequests).toContain("?symbol=NAS100&timeframe=H4");
  await page.getByLabel("Неактивные").click();
  await expect(page.getByLabel("Неактивные")).toBeChecked();
  await expect(page).toHaveURL(/show_inactive=true/);
  await page.goBack();
  await expect(page.getByLabel("Неактивные")).not.toBeChecked();
  await page.goBack();
  await expect(page.getByRole("button", {name:"Claude", exact:true})).toHaveAttribute("aria-pressed","true");
});
