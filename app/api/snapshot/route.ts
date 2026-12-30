import {marketRead} from '@/lib/market-read';
export {historyOptions as OPTIONS} from '@/lib/history-http';
export const dynamic='force-dynamic';
export const maxDuration=60;
export function GET(request:Request){return marketRead(request,'snapshot');}
