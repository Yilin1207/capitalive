import { expect, test, type Page } from "@playwright/test";

const token = "t".repeat(43);
const publicKey = Buffer.from([4, ...Array(64).fill(12)]).toString("base64url");
const endpoint = "https://web.push.apple.com/example-device";

async function chart(page: Page) {
  await page.route("**/api/drawings?**", route => route.fulfill({
    json: new URL(route.request().url()).searchParams.has("owner")
      ? { owner: route.request().headers().authorization === "Bearer " + token }
      : { drawings: [] },
  }));
  await page.route("**/api/candles?**", route => route.fulfill({
    path: "tests/fixtures/capital-NAS100-h4.json", contentType: "application/json",
  }));
  await page.goto("/chart");
  await page.getByRole("button", { name: "Уведомления", exact: true }).click();
  return page.getByRole("dialog", { name: "Уведомления об уровнях Claude" });
}

test("iPhone Safari explains Home Screen installation and keeps guest access read-only", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" });
  });
  const requests: string[] = [];
  page.on("request", req => { if (new URL(req.url()).pathname === "/api/price-alerts") requests.push(req.method()); });
  const dialog = await chart(page);
  await expect(dialog).toContainText("На экран «Домой»");
  await expect(dialog).toContainText("Режим владельца");
  await expect(dialog.getByRole("button", { name: "Включить уведомления" })).toHaveCount(0);
  expect(requests).toEqual([]);
  const manifestUrl = await page.locator('link[rel="manifest"]').getAttribute("href");
  expect(manifestUrl).toBeTruthy();
  const manifest = await (await page.request.get(manifestUrl!)).json();
  expect(manifest.display).toBe("standalone");
  expect(manifest.start_url).toBe("/chart");
  const appleIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute("href");
  for (const [icon, size] of [[appleIcon, 180], ...manifest.icons.map((item: {src: string; sizes: string}) => [item.src, Number(item.sizes.split("x")[0])])] as [string,number][]) {
    const response = await page.request.get(icon);
    expect(response.ok()).toBe(true);
    const png = await response.body();
    expect(png.subarray(1,4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(size);
    expect(png.readUInt32BE(20)).toBe(size);
  }
});

test("a browser push displays the level after the chart window closes", async ({ page, context, browserName, baseURL }) => {
  test.skip(browserName !== "chromium", "Chromium exposes browser push injection through DevTools.");
  const origin = new URL(baseURL!).origin;
  await context.grantPermissions(["notifications"], { origin });
  // Leave a blank tab to drive the browser, with no Capitalive window to handle the push.
  const blank = await context.newPage();
  const driver = await context.newCDPSession(blank);
  await driver.send("ServiceWorker.enable");
  const app = await context.newCDPSession(page);
  let registrationId = "";
  app.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
    const registration = registrations.find(item => item.scopeURL === origin + "/" && !item.isDeleted);
    if (registration) registrationId = registration.registrationId;
  });
  await app.send("ServiceWorker.enable");
  await chart(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/price-alerts-sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
  });
  await expect.poll(() => registrationId).not.toBe("");
  await page.close();
  expect(context.pages().map(tab => tab.url())).toEqual(["about:blank"]);
  const message = { title: "EURUSD · C", body: "BID 1,125", tag: "touch-stop", symbol: "EURUSD", timeframe: "H4" };
  await driver.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data: JSON.stringify(message) });
  await blank.goto("/icons/capitalive-192.png");
  await expect.poll(async () => blank.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (await registration.getNotifications()).map(item => [item.title, item.body, item.tag]);
  })).toContainEqual([message.title, message.body, message.tag]);
});

test("device enrollment requires a tap and restores browser permission and server state on reload", async ({ page }) => {
  await page.addInitScript(({ token, endpoint }) => {
    localStorage.setItem("capitalive.chart.owner", token);
    Object.defineProperty(Notification, "permission", { get: () => localStorage.getItem("test.permission") ?? "default" });
    Object.defineProperty(Notification, "requestPermission", { value: async () => {
      if (!navigator.userActivation.isActive) throw new Error("permission prompt needs a tap");
      localStorage.setItem("test.permission", "granted");
      return "granted";
    } });
    const subscription = {
      endpoint,
      toJSON() { return { endpoint, expirationTime: null, keys: { auth: "fake-auth", p256dh: "fake-key" } }; },
      async unsubscribe() { localStorage.removeItem("test.subscribed"); return true; },
    };
    Object.defineProperty(PushManager.prototype, "subscribe", { value: async (options: PushSubscriptionOptionsInit) => {
      if (!options.userVisibleOnly || !(options.applicationServerKey instanceof Uint8Array) ||
          options.applicationServerKey.byteLength !== 65) throw new Error("invalid subscription options");
      localStorage.setItem("test.subscribed", "1");
      return subscription;
    } });
    Object.defineProperty(PushManager.prototype, "getSubscription", { value: async () => localStorage.getItem("test.subscribed") ? subscription : null });
  }, { token, endpoint });
  const actions: string[] = [];
  let registered = false;
  await page.route("**/api/price-alerts", route => {
    const req = route.request();
    expect(req.headers().authorization).toBe("Bearer " + token);
    if (req.method() === "GET") return route.fulfill({ json: { publicKey } });
    const data = req.postDataJSON();
    expect(data.subscription.endpoint).toBe(endpoint);
    actions.push(data.action);
    if (data.action === "subscribe") registered = true;
    if (data.action === "unsubscribe") registered = false;
    if (data.action === "test" && !registered) return route.fulfill({ status: 404, json: { error: "No active subscription on this device." } });
    return route.fulfill({ json: { ok: true, subscribed: registered } });
  });
  const dialog = await chart(page);
  const enable = dialog.getByRole("button", { name: "Включить уведомления", exact: true });
  const disable = dialog.getByRole("button", { name: "Отключить уведомления", exact: true });
  const sendTest = dialog.getByRole("button", { name: "Отправить тест", exact: true });
  await expect(enable).toBeEnabled();
  expect(actions).toEqual([]);
  expect(await page.evaluate(() => Notification.permission)).toBe("default");
  await enable.click();
  await expect(disable).toBeEnabled();
  await sendTest.click();
  await expect(dialog.getByRole("status")).toContainText("Тест отправлен");
  expect(actions).toEqual(["subscribe", "test"]);
  async function reopen() {
    await page.reload();
    await page.getByRole("button", { name: "Выйти", exact: true }).waitFor();
    await page.getByRole("button", { name: "Уведомления", exact: true }).click();
  }
  await reopen();
  await expect(disable).toBeEnabled();
  expect(actions.at(-1)).toBe("status");
  registered = false;
  await sendTest.click();
  await expect(enable).toBeEnabled();
  await enable.click();
  await expect(disable).toBeEnabled();
  registered = false;
  await reopen();
  await expect(enable).toBeEnabled();
  expect(actions.at(-1)).toBe("status");
  await enable.click();
  await disable.click();
  await expect(enable).toBeEnabled();
  expect(actions.slice(-2)).toEqual(["subscribe", "unsubscribe"]);
  expect(await page.evaluate(() => localStorage.getItem("test.subscribed"))).toBeNull();
  await page.evaluate(() => localStorage.setItem("test.permission", "denied"));
  await reopen();
  await expect(dialog).toContainText("настройках");
  await expect(enable).toHaveCount(0);
});
