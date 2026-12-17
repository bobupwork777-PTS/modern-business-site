
import 'server-only';

import mongoose from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';

import { connectDB } from '@/lib/mongodb';
import WatchlistJob from '@/lib/models/WatchlistJob';

import {
    dateKey,
    groupName,
    groupDays
} from '@/lib/watchlist-analysis/shared';

import type {
    Entry,
    Job
} from '@/lib/watchlist-analysis/shared';

import {
    runDailyReport
} from '@/lib/watchlist-analysis/run';

// ==========================================
// CONFIGURATION
// ==========================================

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type AnalysisLock = {
    _id: string;
    owner: string;
    expiresAt: Date;
};

// ==========================================
// JSON RESPONSE
// ==========================================

function reply(body: unknown, status = 200) {

    return NextResponse.json(body, {
        status,
        headers: {
            'Cache-Control': 'no-store'
        }
    });

}

// ==========================================
// SAFE ERROR MESSAGE
// ==========================================

function safeError(error: unknown): string {

    let message = error instanceof Error
        ? error.message
        : typeof error === 'string'
            ? error
            : 'Unknown server error';

    const secrets = [
        process.env.GEMINI_API_KEY,
        process.env.GROQ_API_KEY,
        process.env.MONGODB_URI,
        process.env.CRON_SECRET,
        process.env.WATCHLIST_SESSION_COOKIE
    ];

    for (const secret of secrets) {

        if (secret?.trim()) {

            message = message
                .split(secret)
                .join('[REDACTED]');

        }

    }

    return message

        .replace(
            /AIza[\w-]+/g,
            '[REDACTED API KEY]'
        )

        .replace(
            /gsk_[\w-]+/g,
            '[REDACTED API KEY]'
        )

        .replace(
            /mongodb(?:\+srv)?:\/\/[^\s]+/gi,
            '[REDACTED DATABASE URI]'
        )

        .replace(
            /([?&]key=)[^&\s]+/gi,
            '$1[REDACTED]'
        )

        .slice(0, 1500);

}

// ==========================================
// APPLICATION ORIGIN
// ==========================================

function getTrustedOrigin(): string {

    const configured =
        process.env.WATCHLIST_APP_ORIGIN?.trim();

    if (configured) {

        const url = new URL(configured);

        const localDevelopment =
            process.env.NODE_ENV === 'development' &&
            url.protocol === 'http:' &&
            ['localhost', '127.0.0.1'].includes(
                url.hostname
            );

        if (
            url.protocol !== 'https:' &&
            !localDevelopment
        ) {

            throw new Error(
                'Invalid WATCHLIST_APP_ORIGIN'
            );

        }

        return url.origin;

    }

    if (process.env.NODE_ENV === 'development') {

        return 'http://localhost:3000';

    }

    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {

        return new URL(
            `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        ).origin;

    }

    if (process.env.VERCEL_URL) {

        return new URL(
            `https://${process.env.VERCEL_URL}`
        ).origin;

    }

    throw new Error(
        'Configure WATCHLIST_APP_ORIGIN'
    );

}

// ==========================================
// MANUAL DAILY ANALYSIS
// ==========================================

export async function POST(req: NextRequest) {

    const startedAt = Date.now();

    let stage = 'Request validation';

    let technology = '';
    let date = '';
    let totalJobs = 0;

    let lock: {
        key: string;
        owner: string;
    } | undefined;

    try {

        // ==========================================
        // SAME-ORIGIN PROTECTION
        // ==========================================

        const origin = req.headers.get('origin');

        if (
            !origin ||
            origin !== req.nextUrl.origin
        ) {

            return reply({
                success: false,
                error: 'Invalid request origin'
            }, 403);

        }

        // ==========================================
        // CONNECT MONGODB
        // ==========================================

        stage = 'MongoDB connection';

        await connectDB();

        const db = mongoose.connection.db!;

        // ==========================================
        // SESSION VALIDATION
        // ==========================================

        stage = 'Session validation';

        const cookieName =
            process.env.WATCHLIST_SESSION_COOKIE?.trim();

        if (!cookieName) {

            return reply({
                success: false,
                error: 'Session configuration missing'
            }, 503);

        }

        const token =
            req.cookies.get(cookieName)?.value;

        if (!token) {

            return reply({
                success: false,
                error: 'Unauthorized'
            }, 401);

        }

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
                error: 'Unauthorized'
            }, 401);

        }

        // ==========================================
        // WATCHLIST PERMISSION CHECK
        // ==========================================

        stage = 'Watchlist permission check';

        const trustedOrigin = getTrustedOrigin();

        const auth = await fetch(

            `${trustedOrigin}/api/watchlist?days=2&page=0`,

            {
                method: 'GET',

                headers: {
                    cookie:
                        req.headers.get('cookie') || ''
                },

                cache: 'no-store',

                redirect: 'manual',

                signal: AbortSignal.timeout(20000)
            }

        );

        if (!auth.ok) {

            console.warn(
                '[Manual Watchlist Analysis] Permission check failed',
                {
                    status: auth.status
                }
            );

            return reply({
                success: false,
                error: 'Watchlist access denied'
            }, 403);

        }

        const authData = await auth.json();

        if (!authData.success) {

            return reply({
                success: false,
                error: 'Watchlist access denied'
            }, 403);

        }

        // ==========================================
        // VALIDATE REQUEST BODY
        // ==========================================

        stage = 'Request body validation';

        const body = await req.json()
            .catch(() => null);

        technology =
            typeof body?.technology === 'string'
                ? groupName(body.technology.trim())
                : '';

        date =
            typeof body?.date === 'string'
                ? body.date.trim()
                : '';

        const now = new Date();

        const oldest = dateKey(
            new Date(
                now.getTime() - 89 * 86400000
            )
        );

        if (
            !technology ||
            technology.length > 100 ||
            !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            date < oldest ||
            date > dateKey(now)
        ) {

            return reply({
                success: false,
                error: 'Invalid technology or date'
            }, 400);

        }

        const start = new Date(
            `${date}T00:00:00+05:30`
        );

        if (
            !Number.isFinite(start.getTime()) ||
            dateKey(start) !== date
        ) {

            return reply({
                success: false,
                error: 'Invalid date'
            }, 400);

        }

        // ==========================================
        // GEMINI CONFIGURATION
        // ==========================================

        stage = 'Gemini configuration';

        const apiKey =
            process.env.GEMINI_API_KEY?.trim();

        const model =
            process.env.GEMINI_MODEL?.trim();

        if (
            !apiKey ||
            apiKey === '[SENSITIVE]'
        ) {

            return reply({
                success: false,
                error: 'GEMINI_API_KEY is missing'
            }, 503);

        }

        if (
            !model ||
            model === '[SENSITIVE]'
        ) {

            return reply({
                success: false,
                error: 'GEMINI_MODEL is missing'
            }, 503);

        }

        const modelName =
            model.replace(/^models\//, '');

        if (!/^[\w.-]+$/.test(modelName)) {

            return reply({
                success: false,
                error: 'Invalid GEMINI_MODEL'
            }, 503);

        }

        console.info(
            '[Manual Watchlist Analysis] Starting',
            {
                technology,
                date,
                model: modelName
            }
        );

        // ==========================================
        // CALCULATE DAILY DATE RANGE
        // ==========================================

        const end = new Date(

            Math.min(
                start.getTime() + 86400000,
                now.getTime()
            )

        );

        // ==========================================
        // FETCH SAVED JOBS
        // ==========================================

        stage = 'Fetch saved jobs';

        const docs = await WatchlistJob

            .find({

                publishedDateTime: {
                    $gte: start,
                    $lt: end
                }

            })

            .select({

                _id: 0,

                upworkJobId: 1,
                ciphertext: 1,
                url: 1,

                title: 1,
                description: 1,

                publishedDateTime: 1,
                createdDateTime: 1,

                hourlyBudgetMin: 1,
                hourlyBudgetMax: 1,

                amount: 1,
                skillGroups: 1

            })

            .lean();

        console.info(
            '[Manual Watchlist Analysis] Jobs retrieved',
            {
                technology,
                date,
                retrievedJobs: docs.length
            }
        );

        // ==========================================
        // NORMALIZE JOB DATA
        // ==========================================

        stage = 'Normalize job data';

        const entries: Entry[] = docs.map(document => {

            const j = document as unknown as Job & {
                skillGroups?: string[];
            };

            return {

                job: {

                    id: j.upworkJobId,

                    upworkJobId: j.upworkJobId,

                    ciphertext: j.ciphertext,

                    url: j.url,

                    title: j.title || '',

                    description: j.description || '',

                    publishedDateTime:
                        j.publishedDateTime
                            ? new Date(
                                j.publishedDateTime
                            ).toISOString()
                            : undefined,

                    createdDateTime:
                        j.createdDateTime
                            ? new Date(
                                j.createdDateTime
                            ).toISOString()
                            : undefined,

                    hourlyBudgetMin:
                        j.hourlyBudgetMin,

                    hourlyBudgetMax:
                        j.hourlyBudgetMax,

                    amount: j.amount

                },

                stacks: Array.isArray(j.skillGroups)

                    ? j.skillGroups.filter(
                        skill =>
                            typeof skill === 'string'
                    )

                    : []

            };

        });

        // ==========================================
        // FILTER TECHNOLOGY JOBS
        // ==========================================

        stage = 'Filter technology jobs';

        const day = groupDays(
            entries,
            technology,
            90
        ).find(group => group.date === date);

        if (!day?.jobs.length) {

            return reply({
                success: false,
                error: 'No matching saved jobs for this date'
            }, 404);

        }

        totalJobs = day.jobs.length;

        console.info(
            '[Manual Watchlist Analysis] Matching jobs',
            {
                technology,
                date,
                totalJobs
            }
        );

        // ==========================================
        // ACQUIRE ANALYSIS LOCK
        // ==========================================

        stage = 'Acquire analysis lock';

        const key = `${technology}:${date}`;

        const owner = randomUUID();

        const locks = db.collection<AnalysisLock>(
            'watchlist_manual_analysis_locks'
        );

        try {

            await locks.updateOne(

                {
                    _id: key,

                    expiresAt: {
                        $lte: new Date()
                    }
                },

                {
                    $set: {

                        owner,

                        expiresAt: new Date(
                            Date.now() + 360000
                        )

                    }
                },

                {
                    upsert: true
                }

            );

        } catch (error) {

            if (
                (error as { code?: number }).code === 11000
            ) {

                return reply({
                    success: false,
                    error: 'Analysis already running for this date'
                }, 409);

            }

            throw error;

        }

        lock = {
            key,
            owner
        };

        // ==========================================
        // RUN GEMINI DAILY REPORT
        // ==========================================

        stage = 'Generate Gemini daily report';

        const analysisStartedAt = Date.now();

        console.info(
            '[Manual Watchlist Analysis] Generating report',
            {
                technology,
                date,
                totalJobs,
                model: modelName
            }
        );

        const report = await runDailyReport(
            technology,
            date,
            day.jobs
        );

        if (!report) {

            throw new Error(
                'Daily analysis completed but report was not saved'
            );

        }

        // ==========================================
        // SUCCESS RESPONSE
        // ==========================================

        stage = 'Completed';

        const durationSeconds = Number(
            (
                (Date.now() - startedAt) / 1000
            ).toFixed(2)
        );

        console.info(
            '[Manual Watchlist Analysis] Completed',
            {
                technology,
                date,
                totalJobs,

                categories:
                    report.categories?.length || 0,

                analysisSeconds: Number(
                    (
                        (Date.now() - analysisStartedAt) /
                        1000
                    ).toFixed(2)
                ),

                durationSeconds
            }
        );

        return reply({

            success: true,

            technology,

            date,

            totalJobs,

            durationSeconds,

            report

        });

    } catch (error) {

        // ==========================================
        // DETAILED ERROR HANDLING
        // ==========================================

        const message = safeError(error);

        const durationSeconds = Number(

            (
                (Date.now() - startedAt) /
                1000
            ).toFixed(2)

        );

        const errorName = error instanceof Error

            ? error.name

            : 'UnknownError';

        console.error(
            '[Manual Watchlist Analysis] Failed',
            {
                stage,
                technology,
                date,
                totalJobs,
                name: errorName,
                message,
                durationSeconds,
                timestamp: new Date().toISOString()
            }
        );

        // ==========================================
        // DETECT ERROR TYPE
        // ==========================================

        let status = 502;

        let errorCode = 'ANALYSIS_FAILED';

        let publicMessage =
            'Manual analysis failed. Check server logs.';

        // Gemini quota exceeded.

        if (
            /HTTP 429|RESOURCE_EXHAUSTED|quota exceeded|rate limit/i
                .test(message)
        ) {

            status = 429;

            errorCode = 'GEMINI_RATE_LIMIT';

            publicMessage =
                'Gemini API quota exceeded. Retry after the quota resets.';

        }

        // Gemini model unavailable.

        else if (
            /Gemini HTTP 404|model.*no longer available/i
                .test(message)
        ) {

            status = 503;

            errorCode = 'GEMINI_MODEL_UNAVAILABLE';

            publicMessage =
                'Gemini model unavailable. Check GEMINI_MODEL.';

        }

        // Invalid or missing configuration.

        else if (
            /GEMINI_API_KEY|GEMINI_MODEL|WATCHLIST_APP_ORIGIN/i
                .test(message)
        ) {

            status = 503;

            errorCode = 'CONFIGURATION_ERROR';

            publicMessage =
                'Server configuration error. Check environment variables.';

        }

        // Request timeout.

        else if (
            /timeout|time budget|timed out/i.test(message) ||
            errorName === 'TimeoutError' ||
            errorName === 'AbortError'
        ) {

            status = 504;

            errorCode = 'ANALYSIS_TIMEOUT';

            publicMessage =
                'Analysis exceeded its execution time limit.';

        }

        // Incomplete AI output.

        else if (
            /MAX_TOKENS|incomplete response/i.test(message)
        ) {

            errorCode = 'GEMINI_INCOMPLETE_RESPONSE';

            publicMessage =
                'Gemini returned an incomplete response.';

        }

        // Invalid category mapping.

        else if (
            /category mapping|category consolidation|invalid gemini categor/i
                .test(message)
        ) {

            errorCode = 'GEMINI_VALIDATION_ERROR';

            publicMessage =
                'Gemini returned invalid category data. Please retry.';

        }

        // MongoDB connection or storage error.

        else if (
            /MongoServerError|MongooseError|MongoNetworkError|MongoServerSelectionError/i
                .test(errorName)
        ) {

            status = 500;

            errorCode = 'DATABASE_ERROR';

            publicMessage =
                'Database operation failed. Check server logs.';

        }

        // ==========================================
        // RETURN ERROR TO FRONTEND
        // ==========================================

        return reply({

            success: false,

            stage,

            technology,

            date,

            totalJobs,

            errorCode,

            durationSeconds,

            error:
                process.env.NODE_ENV === 'development'

                    ? message

                    : publicMessage

        }, status);

    } finally {

        // ==========================================
        // RELEASE ANALYSIS LOCK
        // ==========================================

        if (lock) {

            try {

                await mongoose.connection.db!

                    .collection<AnalysisLock>(
                        'watchlist_manual_analysis_locks'
                    )

                    .deleteOne({

                        _id: lock.key,

                        owner: lock.owner

                    });

                console.info(
                    '[Manual Watchlist Analysis] Lock released',
                    {
                        technology,
                        date
                    }
                );

            } catch (error) {

                console.warn(
                    '[Manual Watchlist Analysis] Lock release failed',
                    {
                        technology,
                        date,
                        message: safeError(error)
                    }
                );

                // Lock expires automatically.

            }

        }

    }

}
