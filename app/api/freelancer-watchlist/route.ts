
import { NextRequest, NextResponse } from 'next/server';

import {
    authorize,
    collections
} from '@/lib/services/freelancerWatchlist';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// ==========================================
// CONFIGURATION
// ==========================================

const PAGE_SIZE = 250;
const MAX_PAGE = 399;
const MAX_DAYS = 60;

const reply = (body: unknown, status = 200) =>
    NextResponse.json(body, {
        status,
        headers: {
            'Cache-Control': 'no-store'
        }
    });

// ==========================================
// GET FREELANCER WATCHLIST HISTORY
// ==========================================

export async function GET(req: NextRequest) {

    try {

        // ==========================================
        // CHECK USER PERMISSIONS
        // ==========================================

        const userId = await authorize(req);

        if (!userId) {

            return reply({
                success: false,
                error: 'Access denied'
            }, 403);
        }

        // ==========================================
        // CONNECT MONGODB
        // ==========================================

        const { jobs, state } =
            await collections();

        // ==========================================
        // READ QUERY PARAMETERS
        // ==========================================

        const searchParams =
            req.nextUrl.searchParams;

        const page = Math.max(
            0,
            Math.min(
                MAX_PAGE,
                Math.floor(
                    Number(searchParams.get('page')) || 0
                )
            )
        );

        const days = Math.max(
            1,
            Math.min(
                MAX_DAYS,
                Math.floor(
                    Number(searchParams.get('days')) || MAX_DAYS
                )
            )
        );

        const now = new Date();

        const from = new Date(
            now.getTime() - days * 86400000
        );

        // ==========================================
        // DATABASE FILTER
        // ==========================================

        const filter = {

            publishedDateTime: {
                $gte: from,
                $lte: now
            }
        };

        // ==========================================
        // LOAD JOBS AND SCAN TIMESTAMPS
        // ==========================================

        const [
            rows,
            timestamps,
            totalJobs
        ] = await Promise.all([

            jobs.find(filter)

                .project({
                    _id: 0,
                    projectId: 1,
                    job: 1,
                    stacks: 1,
                    firstSeen: 1,
                    lastSyncedAt: 1,
                    publishedDateTime: 1
                })

                .sort({
                    publishedDateTime: -1,
                    projectId: 1
                })

                .skip(page * PAGE_SIZE)

                .limit(PAGE_SIZE + 1)

                .toArray(),

            state.findOne({
                key: 'timestamps'
            }),

            jobs.countDocuments(filter)

        ]);

        // ==========================================
        // DECODE TECHNOLOGY TIMESTAMPS
        // ==========================================

        const lastRun = Object.fromEntries(

            Object.entries(
                timestamps?.lastRun || {}
            ).map(([key, value]) => [

                key
                    .replace(/\uff0e/g, '.')
                    .replace(/\uff04/g, '$'),

                value

            ])
        );

        // ==========================================
        // LATEST SUCCESSFUL TECHNOLOGY SCAN
        // ==========================================

        const validScanTimes = Object.values(lastRun)

            .map(value =>
                new Date(String(value)).getTime()
            )

            .filter(value =>
                Number.isFinite(value)
            );

        const lastSuccessfulScan =
            validScanTimes.length

                ? new Date(
                    Math.max(...validScanTimes)
                ).toISOString()

                : null;

        // ==========================================
        // PREPARE JOB RECORDS
        // ==========================================

        const entries = rows

            .slice(0, PAGE_SIZE)

            .map(row => ({

                job: row.job,

                stacks: Array.isArray(row.stacks)
                    ? row.stacks
                    : [],

                firstSeen: row.firstSeen,

                lastSyncedAt: row.lastSyncedAt,

                publishedDateTime:
                    row.publishedDateTime

            }));

        // ==========================================
        // RETURN RESPONSE
        // ==========================================

        return reply({

            success: true,

            entries,

            lastRun,

            lastSuccessfulScan,

            totalJobs,

            page,

            pageSize: PAGE_SIZE,

            totalPages: Math.ceil(
                totalJobs / PAGE_SIZE
            ),

            hasMore:
                rows.length > PAGE_SIZE &&
                page < MAX_PAGE,

            days,

            dateFrom: from.toISOString(),

            dateTo: now.toISOString(),

            loadedAt: new Date().toISOString()

        });

    } catch (error) {

        console.error(
            '[Freelancer Watchlist History]',
            error
        );

        return reply({

            success: false,

            error:
                'Unable to load Freelancer history'

        }, 500);
    }
}
