
import { NextRequest, NextResponse } from 'next/server';

import {
    authorize,
    sameOrigin,
    scan,
    activeGroups
} from '@/lib/services/freelancerWatchlist';

import { timingSafeEqual } from 'node:crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

// ==========================================
// RESPONSE HELPER
// ==========================================

const reply = (
    body: unknown,
    status = 200,
    headers: Record<string, string> = {}
) => NextResponse.json(body, {
    status,
    headers: {
        'Cache-Control': 'no-store',
        ...headers
    }
});

// ==========================================
// CRON AUTHORIZATION
// ==========================================

function authorizeCron(req: NextRequest): boolean {

    const secret = process.env.CRON_SECRET;

    if (!secret) {
        return false;
    }

    const received = Buffer.from(
        req.headers.get('authorization') || ''
    );

    const expected = Buffer.from(
        `Bearer ${secret}`
    );

    return (
        received.length === expected.length &&
        timingSafeEqual(received, expected)
    );
}

// ==========================================
// COMMON REFRESH FUNCTION
// ==========================================

async function refreshData(
    req: NextRequest,
    technologies: string[],
    source: 'manual' | 'cron'
) {

    try {

        console.log(
            '[Freelancer Refresh] Started',
            {
                source,
                technologies,
                totalTechnologies: technologies.length,
                startedAt: new Date().toISOString()
            }
        );

        // ==========================================
        // FETCH AND SAVE FREELANCER JOBS
        // ==========================================

        const result = await scan(
            req,
            technologies
        );

        const busy =
            'busy' in result &&
            result.busy === true;

        const completed =
            result.completed === true;

        const resumable =
            'resumable' in result &&
            result.resumable === true;

        const rateLimited =
            'rateLimited' in result &&
            result.rateLimited === true;

        // ==========================================
        // DETERMINE RESPONSE STATUS
        // ==========================================

        const status = completed
            ? 200
            : busy
                ? 409
                : rateLimited
                    ? 429
                    : resumable
                        ? 202
                        : 503;

        const retryAfterSeconds =
            'retryAfterSeconds' in result
                ? Number(result.retryAfterSeconds) || 3
                : 3;

        console.log(
            '[Freelancer Refresh] Result',
            {
                source,
                ...result
            }
        );

        return reply({

            ...result,

            source,
            technologies,
            totalTechnologies: technologies.length,

            busy,
            completed,
            resumable,
            rateLimited,

            executedAt: new Date().toISOString()

        }, status,

            busy || rateLimited || resumable

                ? {
                    'Retry-After':
                        String(retryAfterSeconds)
                }

                : {}
        );

    } catch (error) {

        console.error(
            '[Freelancer Refresh] Failed',
            error
        );

        return reply({

            success: false,

            completed: false,

            resumable: false,

            source,

            error: error instanceof Error
                ? error.message
                : 'Scan failed'

        }, 503);
    }
}

// ==========================================
// POST: MANUAL REFRESH DATA BUTTON
// ==========================================

export async function POST(req: NextRequest) {

    try {

        // ==========================================
        // AUTHORIZE USER
        // ==========================================

        if (
            !sameOrigin(req) ||
            !await authorize(req)
        ) {

            return reply({

                success: false,

                error: 'Access denied'

            }, 403);
        }

        // ==========================================
        // VALIDATE TECHNOLOGIES
        // ==========================================

        const body = await req.json()
            .catch(() => null);

        if (

            !body ||

            !Array.isArray(body.technologies) ||

            !body.technologies.length ||

            body.technologies.length > 100 ||

            body.technologies.some(

                (x: unknown) =>

                    typeof x !== 'string' ||

                    !x.trim() ||

                    x.length > 200
            )

        ) {

            return reply({

                success: false,

                error: 'Select technologies'

            }, 400);
        }

        const technologies = [

            ...new Set<string>(

                body.technologies.map(
                    (item: string) => item.trim()
                )
            )
        ];

        // ==========================================
        // REFRESH SELECTED TECHNOLOGIES
        // ==========================================

        return await refreshData(
            req,
            technologies,
            'manual'
        );

    } catch (error) {

        console.error(
            '[Freelancer Manual Refresh] Failed',
            error
        );

        return reply({

            success: false,

            completed: false,

            resumable: false,

            error: error instanceof Error
                ? error.message
                : 'Manual refresh failed'

        }, 503);
    }
}

// ==========================================
// GET: AUTOMATIC CRON REFRESH
// ==========================================

export async function GET(req: NextRequest) {

    try {

        // ==========================================
        // VALIDATE CRON SECRET
        // ==========================================

        if (!process.env.CRON_SECRET) {

            return reply({

                success: false,

                error: 'CRON_SECRET is not configured'

            }, 503);
        }

        if (!authorizeCron(req)) {

            return reply({

                success: false,

                error: 'Unauthorized cron request'

            }, 401);
        }

        // ==========================================
        // LOAD ALL ACTIVE TECHNOLOGIES
        // ==========================================

        const groups = await activeGroups();

        const technologies = [
            ...groups.keys()
        ];

        if (!technologies.length) {

            return reply({

                success: false,

                error: 'No active technologies found'

            }, 400);
        }

        console.log(
            '[Freelancer Cron] Started',
            {
                totalTechnologies: technologies.length,
                technologies,
                startedAt: new Date().toISOString()
            }
        );

        // ==========================================
        // SCAN ALL TECHNOLOGIES AND SAVE TO MONGODB
        // ==========================================

        return await refreshData(
            req,
            technologies,
            'cron'
        );

    } catch (error) {

        console.error(
            '[Freelancer Cron] Failed',
            error
        );

        return reply({

            success: false,

            completed: false,

            resumable: false,

            error: error instanceof Error
                ? error.message
                : 'Cron refresh failed'

        }, 503);
    }
}
