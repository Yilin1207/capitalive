import { expect, test } from "@playwright/test";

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
