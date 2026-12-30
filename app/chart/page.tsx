import { connection } from "next/server";
import { LinkedCandleChart } from "@/app/candle-chart";
import { ACTIVE_RESEARCH_SYMBOLS } from "@/lib/active-research-markets";
import { PUBLIC_SYMBOLS, VERIFIED_MARKETS } from "@/lib/capital";

export default async function ChartPage() {
  await connection();
  const instruments = [...ACTIVE_RESEARCH_SYMBOLS,...PUBLIC_SYMBOLS.filter(s=>!ACTIVE_RESEARCH_SYMBOLS.some(v=>s===v))].map(symbol => ({ symbol, name: VERIFIED_MARKETS[symbol].name }));
  return <main>
    <h1>Свечной график</h1>
    <LinkedCandleChart markets={[...PUBLIC_SYMBOLS]} instruments={instruments} />
  </main>;
}
