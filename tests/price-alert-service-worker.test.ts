import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const origin = "https://capitalive.example";

function worker(windows: { url: string; navigate: (url: string) => Promise<unknown> }[] = []) {
  const script = "public/price-alerts-sw.js";
  assert.ok(existsSync(script), "the public push service worker is present");
  const handlers = new Map<string, (event: unknown) => void>();
  const displayed: { title: string; options: NotificationOptions }[] = [];
  const opened: string[] = [];
  const self = {
    location: new URL(origin),
    addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler),
    registration: { showNotification: async (title: string, options: NotificationOptions) => { displayed.push({title, options}); } },
    clients: {
      matchAll: async () => windows,
      openWindow: async (url: string) => { opened.push(url); },
    },
  };
  runInNewContext(readFileSync(script, "utf8"), { self, URL, URLSearchParams });
  async function dispatch(type: string, event: object) {
    const handler = handlers.get(type);
    assert.ok(handler, type + " is handled while the app is closed");
    let work: Promise<void> | undefined;
    handler({ ...event, waitUntil: (value: Promise<void>) => { work = value; } });
    assert.ok(work, "browser keeps the worker alive for " + type);
    await work;
  }
  return { handlers, displayed, opened, dispatch };
}

test("a background push displays the level and opens its BID chart even with every window closed", async () => {
  const w = worker();
  const message = { title: "EURUSD · A", body: "BID 1,125", tag: "alert-1", symbol: "EURUSD", timeframe: "D1", url: "https://unrelated.example/" };
  await w.dispatch("push", { data: { json: () => message } });
  assert.equal(w.displayed.length, 1);
  const { title, options } = w.displayed[0];
  assert.equal(title, message.title);
  assert.equal(options.body, message.body);
  assert.equal(options.tag, message.tag);
  await w.dispatch("notificationclick", { notification: { data: options.data, close() {} } });
  assert.equal(w.opened.length, 1);
  const url = new URL(w.opened[0], origin);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, "/chart");
  assert.equal(url.searchParams.get("symbol"), "EURUSD");
  assert.equal(url.searchParams.get("tf"), "D1");
  assert.equal(url.searchParams.get("side"), "bid");
  assert.equal(url.searchParams.get("layers"), "claude");
  assert.equal(w.handlers.has("fetch"), false, "quote requests go directly to the network");
});

test("clicking reloads an open chart with the requested symbol and focuses it", async () => {
  let navigated: URL | undefined;
  let focused = false;
  const w = worker([{ url: origin + "/chart?symbol=NAS100", async navigate(url) {
    navigated = new URL(url, origin);
    return { async focus() { focused = true; } };
  } }]);
  await w.dispatch("notificationclick", { notification: { data: { symbol: "JP225", timeframe: "H4", url: "//unrelated.example" }, close() {} } });
  assert.equal(navigated?.origin, origin);
  assert.equal(navigated?.pathname, "/chart");
  assert.equal(navigated?.searchParams.get("symbol"), "JP225");
  assert.ok(focused);
  assert.deepEqual(w.opened, []);
});

test("an empty push still displays a notification and its click has a safe destination", async () => {
  const w = worker();
  await w.dispatch("push", { data: null });
  assert.ok(w.displayed[0].title);
  await w.dispatch("notificationclick", { notification: { data: { url: "//unrelated.example" }, close() {} } });
  assert.equal(new URL(w.opened[0], origin).pathname, "/chart");
  assert.equal(new URL(w.opened[0], origin).origin, origin);
});
