import { PUBLIC_SYMBOLS } from "@/lib/capital";
import { instrument } from "@/lib/market-read";
import {
  checkHistoryRequest,
  historyFailure,
  historyJson,
  historySymbol,
  historyOptions,
} from "@/lib/history-http";

export const dynamic = "force-dynamic";
export function GET(request: Request) {
  try {
    checkHistoryRequest(request);
    const p = new URL(request.url).searchParams;
    return historyJson({
      ok: true,
      instruments: (p.has("symbol") ? [historySymbol(p)] : PUBLIC_SYMBOLS).map(
        instrument,
      ),
    });
  } catch (error) {
    return historyFailure(error);
  }
}
export const OPTIONS = historyOptions;
