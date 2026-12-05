import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GET, POST } from "../app/api/price-alerts/route";
import { closeArchive } from "../lib/archive";

test("only the same-origin owner can see the public key, configure a device or request a test alert", async t => {
  const env = { ...process.env };
  const dir = await mkdtemp(join(tmpdir(), "capital-alert-owner-"));
  const token = randomBytes(32).toString("base64url");
  process.env.ARCHIVE_SQLITE_PATH = join(dir, "alerts.sqlite");
  process.env.CAPITALIVE_MCP_TOKEN = token;
  delete process.env.DATABASE_URL;
  delete process.env.VERCEL;
  t.after(async () => {
    await closeArchive();
    process.env = env;
    await rm(dir, { force: true, recursive: true });
  });
  const origin = "https://chart.example";
  const url = origin + "/api/price-alerts";
  const headers = { authorization: "Bearer " + token, origin, "content-type": "application/json" };
  const read = (auth: string, from: string) => GET(new Request(url, { headers: { authorization: auth, origin: from } }));
  assert.equal((await read("", origin)).status, 401);
  assert.equal((await read(headers.authorization, "https://other.example")).status, 403);
  const response = await read(headers.authorization, origin);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const key = await response.json();
  assert.deepEqual(Object.keys(key), ["publicKey"]);
  assert.equal(Buffer.from(key.publicKey, "base64url").length, 65);
  const subscription = { endpoint: "https://web.push.apple.com/Qsecret", expirationTime: null,
    keys: { p256dh: createECDH("prime256v1").generateKeys().toString("base64url"), auth: randomBytes(16).toString("base64url") } };
  const post = (action: string, value: unknown = subscription, auth = headers) => POST(new Request(url, {
    method: "POST", headers: auth, body: JSON.stringify({ action, subscription: value }),
  }));
  for (const action of ["subscribe", "unsubscribe", "status", "test"]) {
    assert.equal((await post(action, subscription, { ...headers, authorization: "" })).status, 401);
    assert.equal((await post(action, subscription, { ...headers, origin: "https://other.example" })).status, 403);
  }
  assert.equal((await post("subscribe", { ...subscription, endpoint: "https://not-a-push-service.invalid/private" })).status, 400);
  assert.deepEqual(await (await post("status")).json(), { ok: true, subscribed: false });
  assert.equal((await post("test")).status, 404);
  assert.equal((await post("unknown")).status, 400);
  assert.equal((await post("unsubscribe")).status, 200);

  // Exercise the real queue client while keeping the subscription and its credentials off the network.
  Object.assign(process.env, { NODE_ENV: "development", VERCEL_CLI_VERSION: "60.0.0",
    VERCEL_QUEUE_BASE_URL: "https://queue.invalid", VERCEL_QUEUE_TOKEN: "local-test" });
  delete process.env.VERCEL_DEPLOYMENT_ID;
  let queueReady = false;
  const queue = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).hostname, "queue.invalid");
    const body = Buffer.from(init.body as Uint8Array).toString();
    for (const privateValue of [subscription.endpoint, subscription.keys.auth, token])
      assert.equal(body.includes(privateValue), false);
    return queueReady ? Response.json({ messageId: "test" }) : new Response("queue unavailable", { status: 503 });
  });
  const retry = await post("subscribe");
  assert.equal(retry.status, 503);
  assert.ok(retry.headers.get("retry-after"));
  assert.equal((await post("status")).status, 503);
  queueReady = true;
  assert.deepEqual(await (await post("status")).json(), { ok: true, subscribed: true });
  assert.deepEqual(await (await post("subscribe")).json(), { ok: true, subscribed: true });
  assert.equal(queue.mock.callCount(), 4);
  assert.deepEqual(await (await post("unsubscribe")).json(), { ok: true, subscribed: false });
  assert.deepEqual(await (await post("status")).json(), { ok: true, subscribed: false });
  assert.equal(queue.mock.callCount(), 5);
});
