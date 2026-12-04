
import 'server-only';

import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { connectDB } from '@/lib/mongodb';
import { syncWatchlist } from '@/lib/services/watchlistSync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ==========================================
// RESPONSE HELPER
// ==========================================

const reply = (
    body: unknown,
    status = 200,
    extraHeaders: Record<string, string> = {}
) => NextResponse.json(body, {
    status,
    headers: {
        'Cache-Control': 'no-store',
        ...extraHeaders
    }
});

// ==========================================
// MANUAL WATCHLIST SYNCHRONIZATION
// ==========================================

export async function POST(req: NextRequest) {

    const startedAt = new Date();

    try {

        // ==========================================
        // RESOLVE APPLICATION ORIGIN
        // ==========================================

        const configured =
            process.env.WATCHLIST_APP_ORIGIN?.trim();

        const origin = configured
            ? new URL(configured).origin
            : process.env.NODE_ENV === 'development'
                ? 'http://localhost:3000'
                : process.env.VERCEL_PROJECT_PRODUCTION_URL
                    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
                    : process.env.VERCEL_URL
                        ? `https://${process.env.VERCEL_URL}`
                        : '';

        if (!origin) {
            return reply({
                success: false,
                completed: false,
                resumable: false,
                error: 'Configure WATCHLIST_APP_ORIGIN.'
            }, 503);
        }

        // ==========================================
        // VALIDATE REQUEST ORIGIN
        // ==========================================

        if (
            req.headers.get('origin') !== origin ||
            req.nextUrl.origin !== origin
        ) {
            return reply({
                success: false,
                completed: false,
                resumable: false,
                error: 'Invalid request origin.'
            }, 403);
        }

        // ==========================================
        // VALIDATE SESSION
        // ==========================================

        const cookieName =
            process.env.WATCHLIST_SESSION_COOKIE;

        if (!cookieName) {
            return reply({
                success: false,
                completed: false,
                resumable: false,
                error: 'Session cookie configuration missing.'
            }, 503);
        }

        const token =
            req.cookies.get(cookieName)?.value;

        if (!token) {
            return reply({
                success: false,
                completed: false,
                resumable: false,
                error: 'Unauthorized.'
            }, 401);
        }

        await connectDB();

        const db = mongoose.connection.db!;

        const session = await db
            .collection('loginsessions')
            .findOne({
                tokenHash: createHash('sha256')
                    .update(token)
                    .digest('hex'),

                expiresAt: {
                    $gt: new Date()
                }
            });

        if (!session) {
            return reply({
                success: false,
                completed: false,
                resumable: false,
                error: 'Unauthorized.'
            }, 401);
        }

        // ==========================================
        // VALIDATE WATCHLIST ACCESS
        // ==========================================

        const auth = await fetch(
            `${origin}/api/watchlist?days=2&page=0`,
            {
                headers: {
                    cookie:
                        req.headers.get('cookie') || ''
                },
                cache: 'no-store',
                redirect: 'manual',
                signal: AbortSignal.timeout(20000)
            }
        );

        if (!auth.ok || !(await auth.json()).success) {
            return reply({
                success: false,
                completed: false,
                resumable: false,
                error: 'Watchlist access denied.'
            }, 403);
        }

        // ==========================================
        // EXECUTE OR RESUME SYNCHRONIZATION
        // ==========================================

        console.log(
            '[Manual Watchlist] Starting synchronization'
        );

        const result = await syncWatchlist(origin);

        const busy =
            'busy' in result &&
            result.busy === true;

        const errors: string[] =
            'errors' in result &&
            Array.isArray(result.errors)
                ? result.errors.map(String)
                : [];

        const completedGroups =
            'completedGroups' in result
                ? Number(result.completedGroups) || 0
                : 0;

        const totalGroups =
            'totalGroups' in result
                ? Number(result.totalGroups) || 0
                : 0;

        // ==========================================
        // READ PERSISTED CHECKPOINT
        // ==========================================

        const state = await db
            .collection('watchlist_sync_state')
            .findOne({
                key: 'daily'
            });

        const tasks = Array.isArray(
            state?.roundRobin?.tasks
        )
            ? state.roundRobin.tasks
            : [];

        const hasCheckpoint = tasks.some(
            (task: { ended?: boolean }) =>
                task.ended !== true
        );

        // ==========================================
        // DETECT SYNCHRONIZATION STATUS
        // ==========================================

        const timeBudgetExceeded = errors.some(
            error =>
                /time budget|execution budget/i.test(error)
        );

        const authenticationError = errors.some(
            error =>
                /unauthorized|authentication|reauth|required.*authorization|\b401\b|\b403\b/i.test(error)
        );

        const cooldownUntil = state?.cooldownUntil
            ? new Date(state.cooldownUntil).getTime()
            : 0;

        const rateLimited =
            cooldownUntil > Date.now() ||
            errors.some(
                error =>
                    /\b429\b|rate.limit|too many requests|cooldown/i.test(error)
            );

        const completed =
            result.success === true &&
            !busy &&
            !hasCheckpoint &&
            (
                !('completed' in result) ||
                result.completed === true
            ) &&
            (
                totalGroups === 0 ||
                completedGroups === totalGroups
            );

        const resumable =
            !completed &&
            !busy &&
            !rateLimited &&
            !authenticationError &&
            hasCheckpoint &&
            timeBudgetExceeded &&
            errors.every(error =>
                /time budget|execution budget/i.test(error)
            );

        // ==========================================
        // CALCULATE PROGRESS
        // ==========================================

        const progress = completed
            ? 100
            : totalGroups > 0
                ? Number(
                    (
                        completedGroups /
                        totalGroups * 100
                    ).toFixed(2)
                )
                : 0;

        const retryAfterSeconds = rateLimited
            ? Math.max(
                1,
                cooldownUntil > Date.now()
                    ? Math.ceil(
                        (cooldownUntil - Date.now()) / 1000
                    )
                    : 300
            )
            : busy
                ? 15
                : resumable
                    ? 3
                    : 0;

        // ==========================================
        // RESPONSE STATUS
        // ==========================================

        let status = 'failed';
        let httpStatus = 503;
        let message =
            'Synchronization incomplete. Check errors.';

        if (busy) {

            status = 'busy';
            httpStatus = 409;

            message =
                'Another synchronization is running.';

        } else if (completed) {

            status = 'success';
            httpStatus = 200;

            message =
                'All technology groups scanned successfully.';

        } else if (authenticationError) {

            status = 'authentication_required';
            httpStatus = 503;

            message =
                'Upwork authorization is required.';

        } else if (rateLimited) {

            status = 'rate_limited';
            httpStatus = 429;

            message =
                'Upwork rate limit reached. Progress saved.';

        } else if (resumable) {

            status = 'partial';
            httpStatus = 202;

            message =
                `Scanned ${completedGroups} of ${totalGroups} technology groups. Progress saved. Ready to continue.`;

        }

        // ==========================================
        // FINAL RESPONSE
        // ==========================================

        const response = {

            ...result,

            success: completed,
            completed,
            resumable,
            busy,
            rateLimited,
            status,
            message,

            completedGroups,
            totalGroups,

            pendingGroups: Math.max(
                0,
                totalGroups - completedGroups
            ),

            progress,

            hasCheckpoint,

            retryAfterSeconds,

            errors,

            startedAt: startedAt.toISOString(),

            finishedAt: new Date().toISOString(),

            durationSeconds: Number(
                (
                    (
                        Date.now() -
                        startedAt.getTime()
                    ) / 1000
                ).toFixed(2)
            )
        };

        console.log(
            '[Manual Watchlist] Synchronization result',
            response
        );

        return reply(
            response,
            httpStatus,
            retryAfterSeconds > 0
                ? {
                    'Retry-After':
                        String(retryAfterSeconds)
                }
                : {}
        );

    } catch (error) {

        console.error(
            '[Manual Watchlist] Synchronization failed',
            error instanceof Error
                ? error.name
                : 'Unknown error'
        );

        return reply({

            success: false,
            completed: false,
            resumable: false,
            status: 'failed',

            error:
                'Watchlist synchronization failed. Check server logs.'

        }, 500);
    }
}
