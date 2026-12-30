import assert from "node:assert/strict";
import test from "node:test";
import { freshness, inSession, instrument, periods } from "../lib/market-read";
import { sessionInfo } from "../lib/analysis-quote";
import { historyFrame, historySymbol } from "../lib/history-http";
import { analysisParams } from "../lib/analysis-http";
import { mergeSundaySessions, weekStart } from "../lib/session-candles";
import { historyDiagnostics } from "../lib/history-diagnostics";
import { bucketStart } from "../lib/ny-grid";
import type { Candle, CandleResponse } from "../lib/candle-data";
import { reconcileOhlc } from "../lib/pa-engine/coverage";
import { GET as raw } from "../app/api/candles/route";
import { GET as catalog } from "../app/api/instruments/route";

test("WTI aliases resolve to spot only, all routes keep canonical symbol and MN1", async () => {
  for (const name of ["USOIL", "wti", "XTIUSD"]) {
    const p = new URLSearchParams({ symbol: name, tf: "MN" });
    assert.equal(historySymbol(p), "USOIL");
    assert.equal(analysisParams(p).symbol, "USOIL");
    assert.equal(historyFrame(p), "MN1");
    const body = await catalog(
      new Request("https://test/api/instruments?" + p),
    ).json();
    assert.deepEqual(body.instruments, [instrument("USOIL")]);
    assert.equal(body.instruments[0].epic, "OIL_CRUDE");
    assert.equal(body.instruments[0].expiry, null);
  }
  for (const query of [
    "tf=H1&timeframe=D1",
    "symbol=CL",
    "tf=M15",
    "grid=invalid",
    "limit=1001",
    "to=tomorrow",
  ]) {
    const response = await raw(
      new Request("https://test/api/candles?" + query),
    );
    assert.equal(response.status, 400, query);
  }
});

test("CLOSED takes precedence on a holiday, timestamps, cadence and scheduled breaks constrain LIVE", () => {
  const quote = {
    bid: 77,
    ask: 77.01,
    source_type: "WEBSOCKET" as const,
    market_status: "TRADEABLE",
    delay_seconds: null,
    age_seconds: 2,
  };
  assert.equal(freshness(quote), "LIVE");
  assert.equal(freshness({ ...quote, market_status: "CLOSED" }), "CLOSED");
  assert.equal(freshness({ ...quote, bid: null }), "ERROR");
  assert.equal(freshness({ ...quote, age_seconds: null }), "STALE");
  assert.equal(freshness({ ...quote, age_seconds: -1 }), "STALE");
  assert.equal(freshness({ ...quote, age_seconds: 61 }), "DELAYED");
  assert.equal(freshness({ ...quote, age_seconds: 301 }), "STALE");
  assert.equal(
    freshness({
      ...quote,
      source_type: "REST",
      delay_seconds: 0,
      age_seconds: 31,
    }),
    "DELAYED",
  );
  const session = sessionInfo({
    zone: "UTC",
    sun: ["23:00 - 00:00"],
    mon: [],
    tue: [],
    wed: ["00:00 - 22:00", "23:00 - 00:00"],
    thu: [],
    fri: [],
    sat: [],
  });
  assert.equal(inSession(session, new Date("2026-12-27T23:00Z")), true);
  assert.equal(inSession(session, new Date("2026-12-26T23:00Z")), false);
  assert.equal(
    freshness({ ...quote, session }, new Date("2026-12-30T22:15Z")),
    "STALE",
  );
  assert.equal(
    freshness({ ...quote, session }, new Date("2026-12-30T23:00Z")),
    "LIVE",
  );
});

const bar = (time: string, n: number): Candle => ({
  time: new Date(time).toISOString(),
  open: { bid: n, ask: n + 1 },
  high: { bid: n + 1, ask: n + 2 },
  low: { bid: n, ask: n + 1 },
  close: { bid: n + 1, ask: n + 2 },
  is_closed: true,
});
test("weekly diagnostics follow actual Sunday grid, NY periods respect both DST transitions", () => {
  for (const iso of ["2026-03-09T10:00Z", "2026-11-02T10:00Z"]) {
    const now = Date.parse(iso);
    for (const tf of ["H4", "D1", "W1"] as const) {
      const start = tf === "W1" ? weekStart(now) : bucketStart(now, tf, "ny");
      const c = bar(new Date(start).toISOString(), 1);
      assert.equal(
        historyDiagnostics(
          { provider_rows: 1, provider_times: [c.time], rejected: [] },
          [c],
          tf,
          now,
          now,
          30,
          tf === "W1" ? "utc_week" : "ny",
        ).current_period.status,
        "present",
      );
    }
  }
});

test("Sunday merge protects original prices, includes the last H4 before Monday in D1 reconciliation", () => {
  const sunday = bar("2026-12-20", 1),
    monday = bar("2026-12-21", 2);
  const orig = structuredClone(monday);
  sunday.low.ask = null;
  assert.equal(mergeSundaySessions([sunday, monday])[0].close.ask, null);
  assert.deepEqual(monday, orig);
  const candles = mergeSundaySessions([bar("2026-12-20", 1), monday]);
  const h4 = [
    bar("2026-12-20T20:00Z", 1),
    ...Array.from({ length: 6 }, (_, i) =>
      bar(new Date(Date.parse(monday.time) + i * 14400000).toISOString(), 2),
    ),
  ];
  const data = {
    H4: { candles: h4, metadata: { grid: "utc" }, fetched_at: "2026-12-22" },
    D1: { candles },
  };
  assert.equal(
    reconcileOhlc(data as never, "D1", "bid", "2026-12-22")?.matched,
    1,
  );
});

test("previous extremes and calendar year open only use observed buckets on the selected side", () => {
  const d = {
    timeframe: "MN1",
    candles: [bar("2026-01-01", 80), bar("2026-02-01", 90)],
    metadata: {
      diagnostics: {
        current_period: { time: "2026-02-01", status: "present" },
      },
    },
  } as CandleResponse;
  assert.equal(periods(d, "ask").year_open, 81);
  assert.equal(periods(d, "bid").previous?.high, 81);
  d.metadata.diagnostics.current_period.status = "not_in_provider_response";
  assert.equal(periods(d, "bid").open, null);
  d.candles.shift();
  assert.equal(periods(d, "ask").year_open, null);
});
