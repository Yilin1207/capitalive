import { marketRead } from "@/lib/market-read";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const escape = (v: unknown) =>
  String(v ?? "—")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (!url.searchParams.has("limit")) url.searchParams.set("limit", "8");
  const response = await marketRead(
    new Request(url, { headers: request.headers }),
    "analysis",
  );
  const d = await response.json();
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'",
  );
  if (!d.ok)
    return new Response(
      "<!doctype html><meta charset=utf-8><pre>" +
        escape(JSON.stringify(d, null, 2)) +
        "</pre>",
      { headers, status: response.status },
    );
  const symbol = escape(d.symbol),
    side = escape(d.quote_type);
  const blocks = Object.keys(d.series)
    .map((tf) => {
      const frame = d.series[tf],
        k = escape(tf);
      const rows = frame.bars
        .map(
          (c: Record<string, unknown>) =>
            "<tr>" +
            [
              c.time,
              c.open,
              c.high,
              c.low,
              c.close,
              c.is_closed ? "Закрыта" : "Формируется",
            ]
              .map((v) => "<td>" + escape(v) + "</td>")
              .join("") +
            "</tr>",
        )
        .join("");
      return `<section><h2>${k} · ${escape(frame.current_period)}</h2>
    <a href="/api/candles?symbol=${symbol}&amp;tf=${k}">OHLC JSON</a>
    ${d.pa_supported ? ` · <a href="/api/chart?symbol=${symbol}&amp;tf=${k}&amp;side=${side}&amp;clean=1">PNG</a> · <a href="/api/structure?symbol=${symbol}&amp;tf=${k}&amp;side=${side}">Структура PA</a>` : ""}
    <p>Загрузка ${escape(frame.fetched_at)} · ${escape(frame.grid)} · ${escape(frame.source)}</p>
    <div><table><thead><tr><th>UTC</th><th>Open</th><th>High</th><th>Low</th><th>Close</th><th>Свеча</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
    })
    .join("");
  const { series, ...meta } = d;
  return new Response(
    `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Capitalive · ${symbol} · OHLC</title><style>body{margin:auto;max-width:960px;padding:18px;color:#e8edf1;background:#16171b;font:16px/1.5 system-ui}a{color:#77dfcb}div{overflow:auto}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{padding:6px;border-bottom:1px solid #373a41;text-align:right}td:first-child,th:first-child{text-align:left}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>
  <main><h1>${symbol} · ${side} · ${escape(d.freshness)}</h1>
  <p>Capital.com · ${escape(d.environment)} · ${escape(d.instrument_type)} · ${escape(d.market_status)}</p>
  <p>Bid ${escape(d.bid)} · Ask ${escape(d.ask)} · Спред ${escape(d.spread)} · Время котировки ${escape(d.timestamp)}</p>
  <p>Проверено ${escape(d.as_of)} · ${escape(d.issues.join(" · "))}</p>
  <a href="/api/analysis?symbol=${symbol}&amp;side=${side}&amp;include_h1=1">Все периоды JSON</a>
  ${blocks}<h2>Источник, уровни и качество</h2><pre>${escape(JSON.stringify(meta, null, 2))}</pre></main></html>`,
    { headers },
  );
}
