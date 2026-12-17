
import { NextRequest } from "next/server";
import { GET as getJobs } from "@/app/api/upwork/jobs/route";

const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 2000;

const sleep = (ms: number) =>
    new Promise(resolve => setTimeout(resolve, ms));

export async function fetchUpworkPage(
    origin: string,
    query: URLSearchParams
): Promise<any> {

    const secret = process.env.CRON_SECRET;

    if (!secret) {
        throw new Error("CRON_SECRET missing");
    }

    const params = new URLSearchParams(query);

    params.set("watchlistMode", "true");

    const url = new URL(
        `/api/upwork/jobs?${params}`,
        origin
    );

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {

        try {

            const req = new NextRequest(url, {
                headers: {
                    Authorization: `Bearer ${secret}`
                }
            });

            const res = await getJobs(req);

            let body: any;

            try {

                body = await res.json();

            } catch {

                throw Object.assign(
                    new Error(
                        `Upwork returned non-JSON response (${res.status})`
                    ),
                    { status: res.status }
                );
            }

            if (!res.ok || body?.success === false) {

                const retry = res.headers.get("Retry-After");

                const ms = retry
                    ? Number.isFinite(Number(retry))
                        ? Number(retry) * 1000
                        : Date.parse(retry) - Date.now()
                    : 0;

                throw Object.assign(
                    new Error(
                        `Upwork request failed (${res.status}): ${
                            String(
                                body?.error ||
                                body?.message ||
                                ""
                            ).slice(0, 2000)
                        }`
                    ),
                    {
                        status: res.status,
                        retryAfterMs: Number.isFinite(ms)
                            ? Math.max(0, ms)
                            : 0
                    }
                );
            }

            if (!body || typeof body !== "object") {
                throw new Error("Invalid Upwork response");
            }

            return body;

        } catch (error) {

            const err = error as Error & {
                status?: number;
                retryAfterMs?: number;
            };

            const status = err.status || 0;

            console.error("[Watchlist Upwork]", {
                skill: params.get("skills"),
                cursor: params.get("after"),
                attempt: attempt + 1,
                status,
                error: err.message
            });

            // Let the main synchronization service
            // handle authorization and rate limits.

            if ([401, 403, 429].includes(status)) {
                throw error;
            }

            const retryable = [
                408,
                500,
                502,
                503,
                504
            ].includes(status);

            if (!retryable || attempt >= MAX_RETRIES) {
                throw error;
            }

            const delay = Math.max(
                RETRY_DELAY_MS * Math.pow(2, attempt),
                err.retryAfterMs || 0
            );

            await sleep(delay);
        }
    }

    throw new Error("Upwork request failed after retries");
}
