import {paHttp} from '@/lib/pa-engine/http';
export const runtime='nodejs';export const dynamic='force-dynamic';// A cold six-market batch loads the broker history for each symbol sequentially.
export const maxDuration=240;
export function GET(request:Request){return paHttp(request,'brief');}
