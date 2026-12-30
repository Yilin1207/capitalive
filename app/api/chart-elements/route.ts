import { canonicalFrame,canonicalSymbol,ACTIVE_RESEARCH_SYMBOLS } from "@/lib/active-research-markets";
import { TIMEFRAMES } from "@/lib/candle-data";
import { getElements, MarketDataError } from "@/lib/chart-mcp/market";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const symbol = ACTIVE_RESEARCH_SYMBOLS.find((item) => item === canonicalSymbol(query.get("symbol")??""));
  const tf = TIMEFRAMES.find((item) => item === canonicalFrame(query.get("timeframe")??query.get("tf")??""));
  const headers = { "Cache-Control": "no-store" };
  if (!symbol || !tf)
    return Response.json({ error: "Unsupported symbol or timeframe." }, { status: 400, headers });
  try {
    const { elements, as_of, price_side } = await getElements(symbol, tf);
    return Response.json({ symbol, timeframe: tf, as_of, price_side, elements }, { headers });
  } catch (error) {
    return Response.json(
      { error: error instanceof MarketDataError ? error.code : "MARKET_DATA_UNAVAILABLE" },
      { status: 503, headers },
    );
  }
}
