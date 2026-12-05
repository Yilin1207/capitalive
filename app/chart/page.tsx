import { connection } from "next/server";
import { LinkedCandleChart } from "@/app/candle-chart";
import { ACTIVE_RESEARCH_SYMBOLS } from "@/lib/active-research-markets";
import { VERIFIED_MARKETS } from "@/lib/capital";

export default async function ChartPage() {
  await connection();
  const instruments = ACTIVE_RESEARCH_SYMBOLS.map(symbol => ({ symbol, name: VERIFIED_MARKETS[symbol].name }));
  return <main>
    <h1>Свечной график</h1>
    <LinkedCandleChart instruments={instruments} />
  </main>;
}
