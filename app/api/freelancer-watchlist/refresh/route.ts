
import { NextRequest, NextResponse } from 'next/server';

import {
    authorize,
    sameOrigin,
    scan
} from '@/lib/services/freelancerWatchlist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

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

export async function POST(req: NextRequest) {

    try {

        // ==========================================
        // AUTHORIZE REQUEST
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
        // SCAN SELECTED TECHNOLOGIES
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
            '[Freelancer Refresh]',
            result
        );

        return reply({

            ...result,

            busy,
            completed,
            resumable,
            rateLimited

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

            error: error instanceof Error
                ? error.message
                : 'Scan failed'

        }, 503);
    }
}
