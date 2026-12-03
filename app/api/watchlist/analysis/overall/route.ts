import 'server-only';
import mongoose from 'mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { connectDB } from '@/lib/mongodb';
import WatchlistJob from '@/lib/models/WatchlistJob';
import { groupName, jobKey, dailyBudgets } from '@/lib/watchlist-analysis/shared';
import type { Job, Category } from '@/lib/watchlist-analysis/shared';
import { analyze } from '@/lib/watchlist-analysis/gemini';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

type OverallReport = { technology: string; days: number; totalJobs: number; categories: Category[]; sourceHash: string; model: string; analyzedAt: Date; averageHourly: number | null; averageFixed: number | null };
type Lock = { _id: string; owner: string; expiresAt: Date };

async function handle(req: NextRequest, generate: boolean) {
    if (generate && req.headers.get('origin') !== req.nextUrl.origin) return reply({ success: false, error: 'Invalid request origin' }, 403);
    let stage = 'MongoDB connection';
    let lease: { key: string; owner: string } | undefined;
    try {
        await connectDB();
        const db = mongoose.connection.db!;
        const cookieName = process.env.WATCHLIST_SESSION_COOKIE;
        const token = cookieName ? req.cookies.get(cookieName)?.value : undefined;
        if (!token) return reply({ success: false, error: 'Unauthorized' }, 401);
        const session = await db.collection('loginsessions').findOne({ tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: { $gt: new Date() } });
        if (!session) return reply({ success: false, error: 'Unauthorized' }, 401);
        // Keep the same permission boundary as the existing watchlist read API.
        const configured = process.env.WATCHLIST_APP_ORIGIN?.trim();
        const trustedOrigin = configured ? new URL(configured).origin : process.env.NODE_ENV === 'development' ? 'http://localhost:3000' : process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '';
        if (!trustedOrigin) return reply({ success: false, error: 'Configure WATCHLIST_APP_ORIGIN' }, 503);
        stage = 'Watchlist permission check';
        const auth = await fetch(`${trustedOrigin}/api/watchlist?days=2&page=0`, { headers: { cookie: req.headers.get('cookie') || '' }, cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(20000) });
        if (!auth.ok || !(await auth.json()).success) return reply({ success: false, error: 'Watchlist access denied' }, 403);
        const body = generate ? await req.json().catch(() => null) : null;
        const rawTechnology = generate ? body?.technology : req.nextUrl.searchParams.get('technology');
        const days = Number(generate ? body?.days : req.nextUrl.searchParams.get('days'));
        if (typeof rawTechnology !== 'string' || !rawTechnology.trim() || rawTechnology.length > 100 || ![2,7,30,90].includes(days)) return reply({ success: false, error: 'Invalid technology or date range' }, 400);
        const technology = groupName(rawTechnology);
        const now = new Date();
        // Same rolling time window as the upper Technology performance table.
        const start = new Date(now.getTime() - days * 86400000);
        stage = 'Retrieve saved jobs';
        const docs = await WatchlistJob.find({ publishedDateTime: { $gte: start, $lte: now } }).select({ _id: 0, upworkJobId: 1, ciphertext: 1, url: 1, title: 1, description: 1, publishedDateTime: 1, createdDateTime: 1, hourlyBudgetMin: 1, hourlyBudgetMax: 1, amount: 1, skillGroups: 1 }).lean();
        const jobs = [...new Map(docs.flatMap(document => {
            const j = document as unknown as Job & { skillGroups?: string[] };
            if (!Array.isArray(j.skillGroups) || !j.skillGroups.some(s => typeof s === 'string' && groupName(s) === technology)) return [];
            const job: Job = { id: j.upworkJobId, upworkJobId: j.upworkJobId, ciphertext: j.ciphertext, url: j.url, title: j.title || '', description: j.description || '', publishedDateTime: j.publishedDateTime ? new Date(j.publishedDateTime).toISOString() : undefined, createdDateTime: j.createdDateTime ? new Date(j.createdDateTime).toISOString() : undefined, hourlyBudgetMin: j.hourlyBudgetMin, hourlyBudgetMax: j.hourlyBudgetMax, amount: j.amount };
            return [[jobKey(job), job] as const];
        })).values()].sort((a,b) => jobKey(a).localeCompare(jobKey(b)));
        const model = process.env.GEMINI_MODEL?.trim();
        const sourceHash = createHash('sha256')
            .update(JSON.stringify({
                version: 3,
                provider: "gemini",
                categoryLimit: 10,
                model,
                jobs
            }))
            .digest('hex');
        const key = `${technology}:${days}`;
        const reports = db.collection<OverallReport & { _id: string }>('watchlist_overall_analysis');
        stage = 'Read cached overall report';
        const existing = await reports.findOne({ _id: key, sourceHash });
        if (!generate || existing || !jobs.length) return reply({ success: true, totalJobs: jobs.length, report: existing });
        if (!process.env.GEMINI_API_KEY?.trim() || !model || [process.env.GEMINI_API_KEY.trim(), model].includes('[SENSITIVE]')) return reply({ success: false, error: 'Gemini configuration missing' }, 503);
        stage = 'Acquire analysis lock';
        const owner = randomUUID();
        const locks = db.collection<Lock>('watchlist_overall_analysis_locks');
        try {
            await locks.updateOne({ _id: key, expiresAt: { $lte: new Date() } }, { $set: { owner, expiresAt: new Date(Date.now() + 360000) } }, { upsert: true });
        } catch (e) {
            if ((e as { code?: number }).code === 11000) return reply({ success: false, error: 'Overall analysis already running. Try again after it completes.' }, 409);
            throw e;
        }
        lease = { key, owner };
        const cached = await reports.findOne({ _id: key, sourceHash });
        if (cached) return reply({ success: true, totalJobs: jobs.length, report: cached });
        stage = 'Gemini classification and consolidation';
        console.info('[Overall Watchlist Analysis] Starting', { technology, days, jobs: jobs.length, model });
        const result = await analyze(technology, jobs);
        const report: OverallReport = { technology, days, totalJobs: jobs.length, ...dailyBudgets(jobs), ...result, sourceHash, analyzedAt: new Date() };
        stage = 'Save overall report';
        await reports.updateOne({ _id: key }, { $set: report }, { upsert: true });
        return reply({ success: true, totalJobs: jobs.length, report });
    } catch (error) {
        let message = error instanceof Error ? error.message : 'Unknown error';
        for (const secret of [process.env.GEMINI_API_KEY, process.env.GROQ_API_KEY, process.env.MONGODB_URI, process.env.CRON_SECRET]) {
            if (secret) message = message.split(secret).join('[REDACTED]');
        }
        message = message.replace(/AIza[\w-]+/g, '[REDACTED API KEY]').replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, '[REDACTED URI]').slice(0, 1000);
        console.error('[Overall Watchlist Analysis]', { stage, error: message });
        return reply({ success: false, stage, error: process.env.NODE_ENV === 'development' ? message : 'Overall analysis failed. Check server logs.' }, 502);
    } finally {
        if (lease) {
            try { await mongoose.connection.db!.collection<Lock>('watchlist_overall_analysis_locks').deleteOne({ _id: lease.key, owner: lease.owner }); } catch { /* lease expires */ }
        }
    }
}
export async function GET(req: NextRequest) { return handle(req, false); }
export async function POST(req: NextRequest) { return handle(req, true); }
