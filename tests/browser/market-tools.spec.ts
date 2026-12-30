import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

test("operator drawings are local, Clean preserves them, compare and layouts unmount", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const data = JSON.parse(
    readFileSync("tests/fixtures/capital-NAS100-h4.json", "utf8"),
  );
  await page.route("**/api/candles?**", (route) => {
    const p = new URL(route.request().url()).searchParams;
    return route.fulfill({
      json: {
        ...data,
        symbol: p.get("symbol"),
        timeframe: p.get("tf") ?? p.get("timeframe"),
      },
    });
  });
  await page.route("**/api/market?**", (route) =>
    route.fulfill({
      json: { symbol: "NAS100", freshness: "CLOSED", issues: [] },
    }),
  );
  await page.goto("/chart?symbol=NAS100&tf=H4&layers=none");
  await expect(page.locator(".feed")).toContainText("CLOSED");
  await page.locator(".manual-tools summary").click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Диапазон DR").click();
  const plot = page.locator(".chart-canvas");
  await plot.click({ position: { x: 340, y: 100 } });
  await expect(page.locator(".manual-tools small")).toContainText("2/2");
  await page.waitForTimeout(500);
  await plot.click({ position: { x: 620, y: 260 } });
  await expect(page.locator(".manual-tools")).toContainText("EQ");
  await button("Чистый график").click();
  await expect(page.locator(".manual-tools")).toContainText("EQ");
  await page.reload();
  await expect(page.locator(".manual-tools")).toContainText("EQ");
  await button("Удалить рисунок").click();
  await button("4 графика").click();
  await expect(page.locator(".extra-pane")).toHaveCount(3);
  await button("Сравнить").click();
  await expect(page.locator(".extra-pane small")).toContainText("общих свечей");
  await button("Инверсия").click();
  await button("1 график").click();
  await expect(page.locator(".extra-host")).toHaveCount(0);
  await page.goto("/chart?symbol=xtiusd&tf=MN&layers=none");
  await expect(page.locator(".ohlc strong")).toHaveText("USOIL · MN1 · BID");
  await page.goto("/chart?symbol=XAUUSD&tf=H1");
  await expect(page.locator(".ohlc strong")).toHaveText("XAUUSD · H1 · BID");
  await page.goto("/chart?symbol=UNKNOWN");
  await expect(page.getByRole("alert").first()).toContainText(
    "не поддерживается",
  );
  expect(errors).toEqual([]);
});
