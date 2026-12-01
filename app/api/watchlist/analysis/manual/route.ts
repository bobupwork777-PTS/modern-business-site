import 'server-only';
import mongoose from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { connectDB } from '@/lib/mongodb';
import WatchlistJob from '@/lib/models/WatchlistJob';
import { dateKey, groupName, groupDays } from '@/lib/watchlist-analysis/shared';
import type { Entry, Job } from '@/lib/watchlist-analysis/shared';
import { runDailyReport } from '@/lib/watchlist-analysis/run';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(req: NextRequest) {
    // Same-origin browser requests only. No cron secret in the browser.
    const origin = req.headers.get('origin');
    if (!origin || origin !== req.nextUrl.origin) return reply({ success: false, error: 'Invalid request origin' }, 403);
    let lock: { key: string; owner: string } | undefined;
    try {
        await connectDB();
        const cookieName = process.env.WATCHLIST_SESSION_COOKIE;
        const token = cookieName ? req.cookies.get(cookieName)?.value : undefined;
        if (!token) return reply({ success: false, error: 'Unauthorized' }, 401);
        const db = mongoose.connection.db!;
        const session = await db.collection('loginsessions').findOne({ tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: { $gt: new Date() } });
        if (!session) return reply({ success: false, error: 'Unauthorized' }, 401);
        // Apply the same dashboard permission middleware to this route as /api/watchlist.
        // Fail closed unless the existing watchlist read endpoint also accepts the session.
        const configured = process.env.WATCHLIST_APP_ORIGIN?.trim();
        const trustedOrigin = configured ? new URL(configured).origin : process.env.NODE_ENV === 'development' ? 'http://localhost:3000' : process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '';
        if (!trustedOrigin) return reply({ success: false, error: 'Configure WATCHLIST_APP_ORIGIN' }, 503);
        const auth = await fetch(`${trustedOrigin}/api/watchlist?days=2&page=0`, { headers: { cookie: req.headers.get('cookie') || '' }, cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(20000) });
        if (!auth.ok || !(await auth.json()).success) return reply({ success: false, error: 'Watchlist access denied' }, 403);
        const body = await req.json().catch(() => null);
        const technology = typeof body?.technology === 'string' ? groupName(body.technology) : '';
        const date = typeof body?.date === 'string' ? body.date : '';
        const now = new Date();
        const oldest = dateKey(new Date(now.getTime() - 89 * 86400000));
        if (!technology || technology.length > 100 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < oldest || date > dateKey(now)) return reply({ success: false, error: 'Invalid technology or date' }, 400);
        const start = new Date(`${date}T00:00:00+05:30`);
        if (!Number.isFinite(start.getTime()) || dateKey(start) !== date) return reply({ success: false, error: 'Invalid date' }, 400);
        if (![process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL].every(v => v?.trim() && v.trim() !== '[SENSITIVE]')) return reply({ success: false, error: 'Gemini environment variables are missing' }, 503);
        const end = new Date(Math.min(start.getTime() + 86400000, now.getTime()));
        const docs = await WatchlistJob.find({ publishedDateTime: { $gte: start, $lt: end } }).select({ _id: 0, upworkJobId: 1, ciphertext: 1, url: 1, title: 1, description: 1, publishedDateTime: 1, createdDateTime: 1, hourlyBudgetMin: 1, hourlyBudgetMax: 1, amount: 1, skillGroups: 1 }).lean();
        const entries: Entry[] = docs.map(document => {
            const j = document as unknown as Job & { skillGroups?: string[] };
            return { job: { id: j.upworkJobId, upworkJobId: j.upworkJobId, ciphertext: j.ciphertext, url: j.url, title: j.title || '', description: j.description || '', publishedDateTime: j.publishedDateTime ? new Date(j.publishedDateTime).toISOString() : undefined, createdDateTime: j.createdDateTime ? new Date(j.createdDateTime).toISOString() : undefined, hourlyBudgetMin: j.hourlyBudgetMin, hourlyBudgetMax: j.hourlyBudgetMax, amount: j.amount }, stacks: Array.isArray(j.skillGroups) ? j.skillGroups.filter(s => typeof s === 'string') : [] };
        });
        const day = groupDays(entries, technology, 90).find(g => g.date === date);
        if (!day?.jobs.length) return reply({ success: false, error: 'No matching saved jobs for this date' }, 404);
        // One manual request per technology/date across browser sessions.
        const key = `${technology}:${date}`;
        const owner = randomUUID();
        const locks = db.collection<{ _id: string; owner: string; expiresAt: Date }>('watchlist_manual_analysis_locks');
        try {
            await locks.updateOne({ _id: key, expiresAt: { $lte: now } }, { $set: { owner, expiresAt: new Date(Date.now() + 360000) } }, { upsert: true });
        } catch (error) {
            if ((error as { code?: number }).code === 11000) return reply({ success: false, error: 'Analysis already running for this date' }, 409);
            throw error;
        }
        lock = { key, owner };
        const report = await runDailyReport(technology, date, day.jobs);
        if (!report) throw new Error('Report not saved');
        return reply({ success: true, report });
    } catch (error) {
        console.error('[Manual Watchlist Analysis]', error instanceof Error ? error.name : 'Unknown error');
        return reply({ success: false, error: 'Analysis failed. Check Gemini and server logs.' }, 502);
    } finally {
        if (lock) {
            try { await mongoose.connection.db!.collection<{ _id: string; owner: string }>('watchlist_manual_analysis_locks').deleteOne({ _id: lock.key, owner: lock.owner }); } catch { /* lease expires automatically for subsequent requests */ }
        }
    }
}
