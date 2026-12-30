// Read-only audit. Store counts and timestamps only, never raw history or credentials.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
const url = new URL(process.argv[2]);
assert.ok(url.protocol === "https:" || url.hostname === "localhost");
const origin = url.origin;
async function read(path) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(origin + path, {
      signal: AbortSignal.timeout(75000),
      redirect: "error",
    });
    if (res.status === 429) {
      await pause(
        1000 *
          Math.min(
            90,
            Math.max(5, Number(res.headers.get("retry-after")) || 60),
          ),
      );
      continue;
    }
    assert.match(res.headers.get("content-type") || "", /application\/json/);
    const body = await res.json();
    if (res.status === 503 && i < 3) {
      await pause(15000);
      continue;
    }
    assert.ok(res.ok && body.ok, path + " " + res.status);
    if (body.coverage === "PARTIAL" && i < 3) {
      await pause(61000);
      continue;
    }
    return body;
  }
  throw Error("Rate limit: " + path);
}
const instruments = (await read("/api/instruments")).instruments;
const result = { origin, started: new Date().toISOString(), markets: [] };
for (const item of instruments) {
  const { symbol, epic } = item;
  const data = await read(
    "/api/analysis?symbol=" + symbol + "&include_h1=1&limit=240",
  );
  assert.equal(data.symbol, symbol);
  assert.equal(data.epic, epic);
  assert.equal(data.layer, "RAW");
  if (data.freshness === "LIVE") {
    assert.ok(data.bid > 0 && data.ask >= data.bid && data.timestamp);
    assert.ok(Date.parse(data.as_of) >= Date.parse(data.timestamp));
  } else assert.equal(data.current_price, null);
  const frames = {};
  for (const tf of item.timeframes) {
    const series = data.series[tf],
      bars = series.bars;
    assert.ok(bars.length, tf);
    let previous = 0,
      missing = 0;
    for (const b of bars) {
      const instant = Date.parse(b.time);
      assert.ok(
        instant > previous && instant <= Date.parse(series.fetched_at),
        symbol + " " + tf,
      );
      assert.equal(typeof b.is_closed, "boolean");
      previous = instant;
      if ([b.open, b.high, b.low, b.close].includes(null)) {
        missing++;
        continue;
      }
      assert.ok(
        0 < b.low &&
          b.low <= Math.min(b.open, b.close) &&
          b.high >= Math.max(b.open, b.close),
        symbol + " " + tf,
      );
    }
    const { bars: unused, ...meta } = series;
    frames[tf] = {
      ...meta,
      count: bars.length,
      first: bars[0].time,
      last: bars.at(-1).time,
      missing,
    };
  }
  result.markets.push({
    symbol,
    epic,
    checked: data.as_of,
    freshness: data.freshness,
    issues: data.issues,
    frames,
    reconciliation: data.reconciliation,
  });
  console.log(
    symbol,
    data.freshness,
    Object.values(frames).reduce((n, x) => n + x.count, 0),
  );
  writeFileSync(
    process.argv[3] ?? "market-access.json",
    JSON.stringify(result, null, 2) + "\n",
  );
  await pause(9500);
}
