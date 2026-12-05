import { connection } from "next/server";
import { LinkedCandleChart } from "@/app/candle-chart";
import { ACTIVE_RESEARCH_SYMBOLS } from "@/lib/active-research-markets";
import { VERIFIED_MARKETS } from "@/lib/capital";
import "../market-feed.css";

export default async function ChartPage() {
  await connection();
  const instruments = ACTIVE_RESEARCH_SYMBOLS.map(symbol => ({ symbol, name: VERIFIED_MARKETS[symbol].name }));
  return <main>
    <h1>Capitalive 2.1</h1>
    <LinkedCandleChart instruments={instruments} />
  </main>;
}
