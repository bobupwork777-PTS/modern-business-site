import { NextRequest } from "next/server";
import { GET as getJobs } from "@/app/api/upwork/jobs/route";

export async function fetchUpworkPage(origin: string, query: URLSearchParams): Promise<any> {
    const secret = process.env.CRON_SECRET;
    if (!secret) throw new Error("CRON_SECRET missing");
    const params = new URLSearchParams(query);
    params.set("watchlistMode", "true");
    const req = new NextRequest(new URL(`/api/upwork/jobs?${params}`, origin), {
        headers: { Authorization: `Bearer ${secret}` }
    });
    const res = await getJobs(req);
    let body: any;
    try { body = await res.json(); } catch { throw new Error(`Upwork returned non-JSON response (${res.status})`); }
    if (!res.ok || body?.success === false) {
        const error = new Error(`Upwork request failed (${res.status}): ${String(body?.error || body?.message || "").slice(0, 2000)}`);
        const retry = res.headers.get("Retry-After");
        const ms = retry ? (Number.isFinite(Number(retry)) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 0;
        throw Object.assign(error, { status: res.status, retryAfterMs: Number.isFinite(ms) ? Math.max(0, ms) : 0 });
    }
    return body;
}
