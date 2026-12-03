import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { connectDB } from '@/lib/mongodb';
import { syncWatchlist } from '@/lib/services/watchlistSync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const reply = (body: unknown, status = 200) => NextResponse.json(body, {
    status, headers: { 'Cache-Control': 'no-store' }
});

export async function POST(req: NextRequest) {
    const startedAt = new Date();
    try {
        const configured = process.env.WATCHLIST_APP_ORIGIN?.trim();
        const origin = configured ? new URL(configured).origin
            : process.env.NODE_ENV === 'development' ? 'http://localhost:3000'
            : process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
            : process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '';
        if (!origin) return reply({ success: false, completed: false, error: 'Configure WATCHLIST_APP_ORIGIN.' }, 503);
        if (req.headers.get('origin') !== origin || req.nextUrl.origin !== origin) {
            return reply({ success: false, completed: false, error: 'Invalid request origin.' }, 403);
        }
        const cookieName = process.env.WATCHLIST_SESSION_COOKIE;
        if (!cookieName) return reply({ success: false, completed: false, error: 'Session cookie configuration missing.' }, 503);
        const token = req.cookies.get(cookieName)?.value;
        if (!token) return reply({ success: false, completed: false, error: 'Unauthorized.' }, 401);
        await connectDB();
        const db = mongoose.connection.db!;
        const session = await db.collection('loginsessions').findOne({
            tokenHash: createHash('sha256').update(token).digest('hex'),
            expiresAt: { $gt: new Date() }
        });
        if (!session) return reply({ success: false, completed: false, error: 'Unauthorized.' }, 401);
        // Reuse the permission boundary shown in the existing overall analysis API.
        const auth = await fetch(`${origin}/api/watchlist?days=2&page=0`, {
            headers: { cookie: req.headers.get('cookie') || '' },
            cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(20000)
        });
        if (!auth.ok || !(await auth.json()).success) {
            return reply({ success: false, completed: false, error: 'Watchlist access denied.' }, 403);
        }
        // Exactly the same service and default scan settings as the daily cron.
        const result = await syncWatchlist(origin);
        const busy = 'busy' in result && result.busy === true;
        const completed = result.success === true && !busy &&
            (!('completed' in result) || result.completed === true);
        return reply({ ...result, success: completed, completed, busy,
            status: busy ? 'busy' : completed ? 'success' : 'partial',
            message: busy ? 'Another synchronization is running.' : completed
                ? 'Upwork synchronization completed.' : 'Synchronization incomplete. Saved records will be reloaded.',
            startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(),
            durationSeconds: (Date.now() - startedAt.getTime()) / 1000
        }, busy ? 409 : completed ? 200 : 503);
    } catch (error) {
        console.error('[Manual Watchlist] Synchronization failed', error instanceof Error ? error.name : 'Unknown error');
        return reply({ success: false, completed: false, error: 'Watchlist synchronization failed. Check server logs.' }, 500);
    }
}
