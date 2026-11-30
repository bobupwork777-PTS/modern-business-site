
import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { syncWatchlist } from "@/lib/services/watchlistSync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const headers = {
    "Cache-Control": "no-store"
};

function reply(body: unknown, status = 200) {
    return NextResponse.json(body, {
        status,
        headers
    });
}

function isAuthorized(
    authorization: string | null,
    secret: string
): boolean {

    if (!authorization) return false;

    const received = Buffer.from(authorization);
    const expected = Buffer.from(`Bearer ${secret}`);

    if (received.length !== expected.length) {
        return false;
    }

    return timingSafeEqual(received, expected);
}

export async function GET(req: NextRequest) {

    const secret = process.env.CRON_SECRET;

    // Validate scheduler configuration
    if (!secret) {
        return reply({
            success: false,
            error: "CRON_SECRET is not configured."
        }, 503);
    }

    // Validate scheduler authorization
    if (!isAuthorized(
        req.headers.get("authorization"),
        secret
    )) {
        return reply({
            success: false,
            error: "Unauthorized"
        }, 401);
    }

    const startedAt = new Date();
    const startTime = Date.now();

    try {

        console.log(
            "[Watchlist Cron] Started:",
            startedAt.toISOString()
        );

        // Automatically detect application origin
        const origin = req.nextUrl.origin;

        // Execute synchronization
        const result = await syncWatchlist(origin);

        const busy =
            "busy" in result && result.busy === true;

        const status = result.success
            ? "success"
            : busy
                ? "busy"
                : "partial";

        const response = {
            ...result,
            status,
            startedAt: startedAt.toISOString(),
            finishedAt: new Date().toISOString(),
            durationSeconds: Number(
                ((Date.now() - startTime) / 1000)
                    .toFixed(2)
            )
        };

        console.log(
            "[Watchlist Cron] Finished:",
            response
        );

        return reply(
            response,
            result.success ? 200 : busy ? 409 : 503
        );

    } catch (error) {

        console.error(
            "[Watchlist Cron] Failed:",
            error
        );

        return reply({
            success: false,
            status: "failed",
            error: "Watchlist synchronization failed.",
            startedAt: startedAt.toISOString(),
            finishedAt: new Date().toISOString(),
            durationSeconds: Number(
                ((Date.now() - startTime) / 1000)
                    .toFixed(2)
            )
        }, 500);
    }
}
