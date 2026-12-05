import {handleCallback} from '@vercel/queue';
import {handleAlertJob} from '@/lib/price-alerts/schedule';

export const runtime = 'nodejs';
export const preferredRegion = 'iad1';
export const maxDuration = 60;
export const POST = handleCallback((message, metadata) => handleAlertJob(message, metadata.topicName));
