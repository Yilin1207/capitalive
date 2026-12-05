import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { getCandles } from "../lib/candles";

test("recorded transport resolves a returned candle anchor in a non-UTC host timezone", () => {
  const output = execFileSync(process.execPath, [
    "--conditions=react-server", "--import", "tsx", "--import", "./tests/rc-upstream-preload.mjs", "-e",
    `const { getCandles, getCandleOpen } = require("./lib/chart-mcp/market");
     (async () => {
       const { candles } = await getCandles("NAS100", "H4", 12);
       const time = candles.at(-2).time;
       console.log(JSON.stringify({ time, snapped: await getCandleOpen("NAS100", "H4", time + 1) }));
     })();`,
  ], { encoding: "utf8", env: {
    ...process.env, TZ: "Asia/Qyzylorda", CAPITALIVE_RC_TEST: "1",
    CAPITAL_API_BASE_URL: "https://demo-api-capital.backend-capital.com",
    CAPITAL_API_KEY: "fixture", CAPITAL_IDENTIFIER: "fixture", CAPITAL_API_PASSWORD: "fixture",
  } });
  const { time, snapped } = JSON.parse(output);
  assert.equal(snapped, time);
});

test("a historical open cursor reaches Capital.com and loads the complete weekly bucket", async t => {
  const previous = { ...process.env };
  process.env.CAPITAL_API_KEY = "fixture-chart-key";
  process.env.CAPITAL_API_PASSWORD = "fixture";
  process.env.CAPITAL_IDENTIFIER = "fixture";
  process.env.CAPITAL_API_BASE_URL = "https://demo-api-capital.backend-capital.com";
  t.after(() => {
    for (const key of ["CAPITAL_API_KEY", "CAPITAL_API_PASSWORD", "CAPITAL_IDENTIFIER", "CAPITAL_API_BASE_URL"]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  const requests: URL[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname === "/api/v1/session")
      return Response.json({}, { headers: { CST: "demo", "X-SECURITY-TOKEN": "fixture" } });
    requests.push(url);
    const times = ["2023-01-06", "2023-01-09", "2023-01-13", "2023-01-16"];
    const to = url.searchParams.get("to") ?? "2999-01-01";
    const prices = times.flatMap((day, i) => {
      const time = day + "T00:00:00", p = { bid: 100 + i, ask: 102 + i };
      return time <= to ? [{ snapshotTimeUTC: time, openPrice: p, highPrice: p, lowPrice: p, closePrice: p }] : [];
    });
    return Response.json({ prices });
  });
  const cursor = Date.parse("2023-01-08") / 1000;
  const week = await getCandles("EURUSD", "W1", 1, false, "utc", cursor);
  assert.equal(week.candles[0].time, "2023-01-08T00:00:00.000Z");
  assert.equal(week.candles[0].close.bid, 102);
  assert.ok(requests.every(r => r.searchParams.get("resolution") === "DAY"));
  const hour = await getCandles("EURUSD", "H1", 1, false, "utc", cursor);
  assert.equal(hour.candles[0].time, "2023-01-06T00:00:00.000Z");
  assert.equal(requests.at(-1)?.searchParams.get("to"), "2023-01-08T00:00:00");
});
