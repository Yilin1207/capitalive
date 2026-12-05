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

test("the installed worker hands a simulated push to the OS after the chart window closes", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "Playwright exposes running service workers on Chromium.");
  await context.newPage();
  await chart(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/price-alerts-sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
  });
  const worker = context.serviceWorkers().find(item => item.url().endsWith("/price-alerts-sw.js"))!;
  await page.close();
  expect(context.pages().map(tab => tab.url())).toEqual(["about:blank"]);
  const message = { title: "EURUSD · C", body: "BID 1,125", tag: "touch-stop", symbol: "EURUSD", timeframe: "H4" };
  const notifications = await worker.evaluate(async payload => {
    const scope = self as unknown as { registration: ServiceWorkerRegistration; PushEvent: new (name: string, init: { data: string }) => Event };
    const event = new scope.PushEvent("push", { data: JSON.stringify(payload) });
    // The headless OS has no notification tray. Capture what the running worker sends to it.
    const shown: [string, string | undefined, string | undefined][] = [];
    scope.registration.showNotification = async (title, options) => { shown.push([title, options?.body, options?.tag]); };
    // Stand in for the push provider and the event lifetime supplied by the browser.
    let work: Promise<void> | undefined;
    Object.defineProperty(event, "waitUntil", { value: (promise: Promise<void>) => { work = promise; } });
    self.dispatchEvent(event);
    await work;
    return shown;
  }, message);
  expect(notifications).toContainEqual([message.title, message.body, message.tag]);
});

async function simulatePushProvider(page: Page) {
  await page.addInitScript(({ token, endpoint }) => {
    localStorage.setItem("capitalive.chart.owner", token);
    Object.defineProperty(Notification, "permission", { get: () => localStorage.getItem("test.permission") ?? "default" });
    Object.defineProperty(Notification, "requestPermission", { value: async () => {
      if (!navigator.userActivation.isActive) throw new Error("permission prompt needs a tap");
      localStorage.setItem("test.permission", "granted");
      return "granted";
    } });
    const subscription = (url: string) => ({
      endpoint: url,
      toJSON() { return { endpoint: url, expirationTime: null, keys: { auth: "fake-auth", p256dh: "fake-key" } }; },
      async unsubscribe() { localStorage.removeItem("test.subscribed"); return true; },
    });
    Object.defineProperty(PushManager.prototype, "subscribe", { value: async (options: PushSubscriptionOptionsInit) => {
      if (!options.userVisibleOnly || !(options.applicationServerKey instanceof Uint8Array) ||
          options.applicationServerKey.byteLength !== 65) throw new Error("invalid subscription options");
      let url = localStorage.getItem("test.subscribed");
      if (!url) {
        const count = Number(localStorage.getItem("test.issued") ?? 0) + 1;
        url = endpoint + "/" + count;
        localStorage.setItem("test.issued", String(count));
        localStorage.setItem("test.subscribed", url);
      }
      return subscription(url);
    } });
    Object.defineProperty(PushManager.prototype, "getSubscription", { value: async () => {
      const url = localStorage.getItem("test.subscribed");
      return url ? subscription(url) : null;
    } });
  }, { token, endpoint });
}

async function reopen(page: Page) {
  await page.reload();
  await page.getByRole("button", { name: "Выйти", exact: true }).waitFor();
  await page.getByRole("button", { name: "Уведомления", exact: true }).click();
}

test("device enrollment requires a tap and replaces expired subscriptions after a test or reload", async ({ page }) => {
  await simulatePushProvider(page);
  const actions: string[] = [];
  const enrollments: string[] = [];
  let registered: string | null = null;
  await page.route("**/api/price-alerts", route => {
    const req = route.request();
    expect(req.headers().authorization).toBe("Bearer " + token);
    if (req.method() === "GET") return route.fulfill({ json: { publicKey } });
    const data = req.postDataJSON();
    actions.push(data.action);
    if (data.action === "subscribe") { registered = data.subscription.endpoint; enrollments.push(data.subscription.endpoint); }
    if (data.action === "unsubscribe") registered = null;
    const subscribed = registered === data.subscription.endpoint;
    if (data.action === "test" && !subscribed) return route.fulfill({ status: 404, json: { error: "No active subscription on this device." } });
    return route.fulfill({ json: { ok: true, subscribed } });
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
  await reopen(page);
  await expect(disable).toBeEnabled();
  expect(actions.at(-1)).toBe("status");
  registered = null;
  await sendTest.click();
  await expect(enable).toBeEnabled();
  await enable.click();
  await expect(disable).toBeEnabled();
  expect(enrollments).toEqual([endpoint + "/1", endpoint + "/2"]);
  registered = null;
  await reopen(page);
  await expect(enable).toBeEnabled();
  expect(actions.at(-1)).toBe("status");
  await enable.click();
  await disable.click();
  await expect(enable).toBeEnabled();
  expect(enrollments).toEqual([endpoint + "/1", endpoint + "/2", endpoint + "/3"]);
  expect(actions.slice(-2)).toEqual(["subscribe", "unsubscribe"]);
  expect(await page.evaluate(() => localStorage.getItem("test.subscribed"))).toBeNull();
  await page.evaluate(() => localStorage.setItem("test.permission", "denied"));
  await reopen(page);
  await expect(dialog).toContainText("настройках");
  await expect(enable).toHaveCount(0);
});

test("an uncertain enrollment preserves a registered endpoint and rotates only after confirmed absence", async ({ page }) => {
  await simulatePushProvider(page);
  const enrollments: string[] = [];
  let registered: string | null = null;
  let statusUnavailable = true;
  await page.route("**/api/price-alerts", route => {
    const req = route.request();
    if (req.method() === "GET") return route.fulfill({ json: { publicKey } });
    const { action, subscription } = req.postDataJSON();
    if (action === "subscribe") {
      registered = subscription.endpoint;
      enrollments.push(subscription.endpoint);
      if (enrollments.length === 1) return route.abort("connectionreset");
    }
    if (action === "status" && statusUnavailable) return route.fulfill({ status: 503, json: { error: "Unavailable" } });
    return route.fulfill({ json: { ok: true, subscribed: registered === subscription.endpoint } });
  });
  const dialog = await chart(page);
  const enable = dialog.getByRole("button", { name: "Включить уведомления", exact: true });
  const disable = dialog.getByRole("button", { name: "Отключить уведомления", exact: true });
  await enable.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await reopen(page);
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("test.subscribed"))).toBe(endpoint + "/1");
  statusUnavailable = false;
  await dialog.getByRole("button", { name: "Повторить проверку" }).click();
  await expect(disable).toBeEnabled();
  expect(enrollments).toEqual([endpoint + "/1"]);
  registered = null;
  await reopen(page);
  await enable.click();
  await expect(disable).toBeEnabled();
  expect(enrollments).toEqual([endpoint + "/1", endpoint + "/2"]);
});
