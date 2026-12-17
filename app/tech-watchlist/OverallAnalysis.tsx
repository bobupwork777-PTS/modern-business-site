'use client';

import { useEffect, useRef, useState } from 'react';
import { jobUrl } from '@/lib/watchlist-analysis/shared';
import type { Category, Entry } from '@/lib/watchlist-analysis/shared';
import AnalysisLoader from './AnalysisLoader';

type Report = { totalJobs: number; categories: Category[]; model: string; analyzedAt: string };
type Props = { technology: string; days: number; entries: Record<string, Entry>; refreshKey: unknown };

export default function OverallAnalysis({ technology, days, entries, refreshKey }: Props) {
    const [report, setReport] = useState<Report | null>(null);
    const [total, setTotal] = useState<number | null>(null);
    const [loading, setLoading] = useState(true);
    const [running, setRunning] = useState(false);
    const [waiting, setWaiting] = useState(false);
    const [error, setError] = useState('');
    const active = useRef<AbortController | null>(null);
    const lock = useRef(false);

    useEffect(() => {
        active.current?.abort();
        lock.current = false;
        setRunning(false); setWaiting(false); setReport(null); setTotal(null); setError('');
        if (!technology) { setLoading(false); return; }
        const controller = new AbortController();
        active.current = controller;
        setLoading(true);
        async function loadReport() {
            try {
                const query = new URLSearchParams({ technology, days: String(days) });
                const response = await fetch(`/api/watchlist/analysis/overall?${query}`, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
                const data = await response.json();
                if (!response.ok || !data.success) throw new Error(data.error || 'Unable to load overall report');
                if (controller.signal.aborted) return;
                setReport(data.report || null); setTotal(data.totalJobs ?? null);
            } catch (e) {
                if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load overall report');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }
        void loadReport();
        return () => { controller.abort(); active.current?.abort(); };
    }, [technology, days, refreshKey]);

    async function generate() {
        if (lock.current || loading || running || !technology || total === 0) return;
        lock.current = true; setRunning(true); setWaiting(false); setError('');
        active.current?.abort();
        const controller = new AbortController(); active.current = controller;
        const previousAnalyzedAt = report?.analyzedAt;
        try {
            const response = await fetch('/api/watchlist/analysis/overall', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ technology, days }), signal: controller.signal });
            if (controller.signal.aborted) return;
            if (response.status === 409) {
                setWaiting(true);
                const query = new URLSearchParams({ technology, days: String(days) });
                const deadline = Date.now() + 370000;
                while (!controller.signal.aborted && Date.now() < deadline) {
                    await new Promise<void>(resolve => setTimeout(resolve, 5000));
                    if (controller.signal.aborted) return;
                    const check = await fetch(`/api/watchlist/analysis/overall?${query}`, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
                    const current = await check.json();
                    if (!check.ok || !current.success) throw new Error(current.error || 'Unable to check analysis status');
                    if (controller.signal.aborted) return;
                    setTotal(current.totalJobs ?? null);
                    if (current.report && current.report.analyzedAt !== previousAnalyzedAt) { setReport(current.report); return; }
                }
                if (!controller.signal.aborted) throw new Error('No new report was detected. Please try generating the overall analysis again.');
                return;
            }
            const data = await response.json();
            if (!response.ok || !data.success) throw new Error(data.error || 'Analysis failed');
            if (!controller.signal.aborted) { setReport(data.report || null); setTotal(data.totalJobs ?? null); }
        } catch (e) {
            if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Analysis failed');
        } finally {
            if (active.current === controller && !controller.signal.aborted) { setRunning(false); setWaiting(false); lock.current = false; }
        }
    }

    if (!technology) return null;
    const covered = report ? new Set(report.categories.flatMap(c => c.jobIds)).size : 0;
    const topSkills = [...(report?.categories || [])].filter(c => c.jobCount > 0 && !/^other\s*\/\s*unclear$/i.test(c.name.trim())).sort((a,b) => b.jobCount-a.jobCount || a.name.localeCompare(b.name)).slice(0,10);
    const coverage = report && report.totalJobs > 0 ? `${(covered / report.totalJobs * 100).toFixed(1)}%` : '-';
    const isBusy = loading || running;

    return (
        <section aria-busy={isBusy} className="mb-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div><h3 className="text-lg font-bold text-[#0F173B]">Overall Job Analysis Report</h3><p className="mt-1 text-xs text-slate-500">{technology} · Last {days} days · Top 10 skills</p></div>
                <button type="button" onClick={generate} disabled={isBusy || total === 0} className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#0F173B] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-900 disabled:cursor-not-allowed disabled:opacity-50">
                    {isBusy && <span aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none rounded-full border-2 border-white/30 border-t-[#76DC40]" />}
                    {loading ? 'Loading report...' : waiting ? 'Checking analysis...' : running ? 'Analyzing jobs...' : 'Generate Overall Analysis'}
                </button>
            </div>
            <div className="mb-4 grid gap-3 sm:grid-cols-3">
                {[['Total jobs', total ?? '-'], ['Top skills shown', report ? topSkills.length : '-'], ['Analysis coverage', coverage]].map(([label, value]) => <div key={label} className="rounded-lg border border-slate-200 bg-white px-4 py-3"><p className="text-xs font-medium text-slate-500">{label}</p>{loading ? <div className="mt-2 h-7 w-20 animate-pulse motion-reduce:animate-none rounded bg-slate-200" /> : <p className="mt-1 text-2xl font-bold text-[#0F173B]">{value}</p>}</div>)}
            </div>
            {error && <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
            {loading && <AnalysisLoader title="Loading Overall Report" description={`Retrieving saved analysis for ${technology} from the last ${days} days.`} />}
            {!loading && running && <AnalysisLoader title={waiting ? 'Checking Existing Analysis' : 'Generating Overall Analysis'} description={waiting ? 'An analysis is already running or its temporary lock has not expired. Checking for a newly saved report every 5 seconds.' : `AI is analyzing ${total ?? 'the selected'} jobs for ${technology} and identifying the top 10 in-demand skills. Keep this page open.`} />}
            {!isBusy && !report && !error && <div className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-10 text-center"><p className="text-sm font-semibold text-[#0F173B]">{total === 0 ? 'No jobs available' : 'No overall report generated'}</p><p className="mt-2 text-xs text-slate-500">{total === 0 ? 'Try selecting a different technology or date range.' : 'Click Generate Overall Analysis to identify the most in-demand skills.'}</p></div>}
            {!isBusy && report && <>
                <div className="grid gap-3 lg:grid-cols-2">{topSkills.map((category, index) => <div key={category.name} className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="flex items-center justify-between gap-2"><span className="text-sm font-semibold text-[#0F173B]">{index + 1}. {category.name}</span><span className="whitespace-nowrap text-xs font-medium text-slate-600">{category.jobCount} jobs ({category.percentage}%)</span></div>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-[#76DC40] transition-all duration-500" style={{ width: `${Math.max(0, Math.min(100, category.percentage))}%` }} /></div>
                    <details className="mt-3 text-xs text-slate-600"><summary className="cursor-pointer font-medium text-blue-600 hover:underline">View matching jobs</summary><div className="mt-2 max-h-60 overflow-auto">{[...new Set(category.jobIds)].map(id => { const job = entries[id]?.job; const url = job ? jobUrl(job) : null; return <div key={id} className="border-b border-slate-100 py-2">{url ? <a href={url} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-600 hover:underline">{job?.title || 'Untitled job'} ↗</a> : <span>{job?.title || 'Job details unavailable'}</span>}</div>; })}</div></details>
                </div>)}</div>
                {!topSkills.length && <p className="rounded-lg bg-white p-4 text-sm text-slate-500">No specific skills identified.</p>}
                <div className="mt-4 border-t border-slate-200 pt-3"><p className="text-xs text-slate-500">AI model: {report.model}{' · '}{new Date(report.analyzedAt).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true })}{' · Jobs can appear in multiple categories.'}</p></div>
            </>}
        </section>
    );
}
