import { expect, test } from "@playwright/test";

test("public pages share the terminal navigation and fit a narrow viewport", async ({page}) => {
  await page.setViewportSize({width:360,height:800});
  await page.route("**/api/candles?**", route => route.fulfill({path:"tests/fixtures/capital-NAS100-h4.json",contentType:"application/json"}));
  await page.route("**/api/drawings?**", route => route.fulfill({json:{drawings:[]}}));
  await page.goto("/chart?symbol=NAS100&tf=H4&layers=claude");
  const header = page.getByRole("banner");
  for (const href of ["/chart","/knowledge","/research","/research/blind","/"]) {
    const link = header.locator('a[href="'+href+'"]');
    if (href !== "/chart") await link.click();
    await expect(link).toHaveAttribute("aria-current","page");
    await expect(page.locator("main h1")).toBeVisible();
    await expect(page.locator("body")).toHaveCSS("color","rgb(237, 238, 242)");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth), href).toBeLessThanOrEqual(360);
  }
  await page.setViewportSize({width:320,height:760});
  const fractal = page.getByRole("combobox",{name:"H4 Fractal High",exact:true});
  await expect(fractal).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth), "320px H4 range controls").toBeLessThanOrEqual(320);
  await expect(page.locator(".chart-panel").first()).toHaveCSS("border-top-left-radius","0px");
  await expect(page.getByRole("button",{name:"H4",exact:true}).first()).toHaveCSS("border-top-left-radius","0px");
});
