import 'server-only';
import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { connectDB } from '@/lib/mongodb';
import { syncWatchlist } from '@/lib/services/watchlistSync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const reply = (body: unknown, status = 200, retry = 0) => NextResponse.json(body, {
    status, headers: { 'Cache-Control': 'no-store', ...(retry > 0 ? { 'Retry-After': String(retry) } : {}) }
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
        const auth = await fetch(`${origin}/api/watchlist?days=2&page=0`, {
            headers: { cookie: req.headers.get('cookie') || '' },
            cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(20000)
        });
        if (!auth.ok || !(await auth.json()).success) {
            return reply({ success: false, completed: false, error: 'Watchlist access denied.' }, 403);
        }
        const body = await req.json().catch(() => null);
        if (!Array.isArray(body?.technologies) || !body.technologies.length ||
            !body.technologies.every((name: unknown) => typeof name === 'string' && name.trim().length > 0 && name.length <= 200)) {
            return reply({ success: false, completed: false, error: 'Select at least one valid technology.' }, 400);
        }
        const technologies: string[] = [...new Set<string>(body.technologies.map((name: string) => name.trim()))];
        const result = await syncWatchlist(origin, technologies);
        const busy = 'busy' in result && result.busy === true;
        const errors = Array.isArray(result.errors) ? result.errors.map(String) : [];
        const completedGroups = 'completedGroups' in result ? Number(result.completedGroups) || 0 : 0;
        const totalGroups = 'totalGroups' in result ? Number(result.totalGroups) || 0 : 0;
        const state = await db.collection('watchlist_sync_state').findOne({ key: 'daily' });
        const checkpointKey = 'checkpointKey' in result ? result.checkpointKey : undefined;
        const scope = typeof checkpointKey === 'string' && checkpointKey.startsWith('manualCheckpoints.')
            ? checkpointKey.slice('manualCheckpoints.'.length) : '';
        const tasks = scope ? state?.manualCheckpoints?.[scope]?.tasks : undefined;
        const hasCheckpoint = Array.isArray(tasks) && tasks.some((task: { ended?: boolean }) => task.ended !== true);
        const cooldown = state?.cooldownUntil ? new Date(state.cooldownUntil).getTime() : 0;
        const rateLimited = cooldown > Date.now() || errors.some(e => /\b429\b|rate.limit|too many requests|cooldown/i.test(e));
        const authError = errors.some(e => /unauthorized|authentication|reauth|required.*authorization|\b401\b|\b403\b/i.test(e));
        const invalidSelection = errors.some(e => /selected technologies are no longer active/i.test(e));
        const completed = result.success === true && !busy && !hasCheckpoint && totalGroups > 0 && completedGroups === totalGroups;
        const resumable = !completed && !busy && !rateLimited && !authError && hasCheckpoint && errors.length > 0 && errors.every(e => /time budget|execution budget/i.test(e));
        const retry = busy ? 15 : rateLimited ? Math.max(1, cooldown > Date.now() ? Math.ceil((cooldown - Date.now()) / 1000) : 300) : resumable ? 3 : 0;
        const status = busy ? 'busy' : completed ? 'success' : invalidSelection ? 'invalid_selection' : authError ? 'authentication_required' : rateLimited ? 'rate_limited' : resumable ? 'partial' : 'failed';
        const httpStatus = busy ? 409 : completed ? 200 : invalidSelection ? 400 : authError ? 503 : rateLimited ? 429 : resumable ? 202 : 503;
        const message = busy ? 'Another synchronization is running.' : completed ? 'Selected technologies scanned successfully.' : resumable ? `Scanned ${completedGroups} of ${totalGroups} selected groups. Progress saved. Ready to continue.` : rateLimited ? 'Upwork rate limit reached. Progress saved.' : errors.join(' | ') || 'Synchronization incomplete.';
        const response = { ...result, success: completed, completed, busy, resumable, rateLimited, status, message,
            selectedTechnologies: technologies, completedGroups, totalGroups, pendingGroups: Math.max(0, totalGroups - completedGroups),
            progress: totalGroups ? Math.round(completedGroups / totalGroups * 100) : 0,
            hasCheckpoint, retryAfterSeconds: retry, errors, startedAt: startedAt.toISOString(),
            finishedAt: new Date().toISOString(), durationSeconds: (Date.now() - startedAt.getTime()) / 1000 };
        console.log('[Manual Watchlist] Synchronization result', response);
        return reply(response, httpStatus, retry);
    } catch (error) {
        console.error('[Manual Watchlist] Synchronization failed', error instanceof Error ? error.name : 'Unknown error');
        return reply({ success: false, completed: false, resumable: false, error: 'Watchlist synchronization failed. Check server logs.' }, 500);
    }
}
