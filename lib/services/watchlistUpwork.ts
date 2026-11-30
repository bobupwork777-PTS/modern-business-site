import { NextRequest } from 'next/server';
import { GET as getJobs } from '@/app/api/upwork/jobs/route';
// Adapter: existing GET must support server-side Upwork credentials without a browser session.
// Never disable authentication on the public Upwork route to make the cron work.
export async function fetchUpworkPage(origin: string, query: URLSearchParams): Promise<any> {
  const req = new NextRequest(new URL(`/api/upwork/jobs?${query}`, origin), {
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` }
  });
  const res = await getJobs(req);
  let body: any; try { body = await res.json(); } catch { throw new Error('Upwork returned non-JSON response'); }
  if (!res.ok || body?.success === false) {
    if (res.status===401 || res.status===403) throw new Error('Upwork route requires server-side authentication integration');
    throw new Error(`Upwork request failed (${res.status}): ${String(body?.error || body?.message || '').slice(0,200)}`);
  }
  return body;
}
