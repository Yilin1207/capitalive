import {handleSchedule} from '@vercel/schedules';
import {ensureAlertMonitor} from '@/lib/price-alerts/schedule';

export const runtime = 'nodejs';
// Only the private Production schedule should wake the monitor after an outage or a deployment.
export const POST = handleSchedule(async () => {
  if (process.env.VERCEL_ENV === 'production') await ensureAlertMonitor();
});
