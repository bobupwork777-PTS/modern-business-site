'use client';
import { useEffect, useRef, useState } from 'react';
import { jobUrl } from '@/lib/watchlist-analysis/shared';
import type { Category, Entry } from '@/lib/watchlist-analysis/shared';

type Report = { totalJobs: number; categories: Category[]; model: string; analyzedAt: string };
type Props = { technology: string; days: number; entries: Record<string, Entry>; refreshKey: unknown };

export default function OverallAnalysis({ technology, days, entries, refreshKey }: Props) {
    const [report, setReport] = useState<Report | null>(null);
    const [total, setTotal] = useState<number | null>(null);
    const [loading, setLoading] = useState(false);
    const [running, setRunning] = useState(false);
    const [error, setError] = useState('');
    const [waiting, setWaiting] = useState(false);
    const active = useRef<AbortController | null>(null);
    const lock = useRef(false);
    useEffect(() => {
        active.current?.abort();
        lock.current = false;
        setRunning(false); setWaiting(false); setReport(null); setTotal(null); setError('');
        if (!technology) { setLoading(false); return; }
        const controller = new AbortController(); active.current = controller;
        setLoading(true);
        fetch(`/api/watchlist/analysis/overall?${new URLSearchParams({ technology, days: String(days) })}`, { cache: 'no-store', signal: controller.signal })
            .then(async res => { const data = await res.json(); if (!res.ok || !data.success) throw new Error(data.error || 'Unable to load overall report'); if (!controller.signal.aborted) { setReport(data.report || null); setTotal(data.totalJobs); } })
            .catch((e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load overall report'); })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => { active.current?.abort(); };
    }, [technology, days, refreshKey]);

    async function generate() {
        if (lock.current || loading || !technology) return;
        lock.current = true; setRunning(true); setError('');
        const controller = new AbortController(); active.current = controller;
        try {
            const res = await fetch('/api/watchlist/analysis/overall', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ technology, days }), signal: controller.signal });
            if (res.status === 409) {
                // Another request holds the server-side analysis lease.
                // Read-only polling never starts additional Groq requests.
                setWaiting(true);
                const query = new URLSearchParams({ technology, days: String(days) });
                const deadline = Date.now() + 370000;
                while (!controller.signal.aborted && Date.now() < deadline) {
                    await new Promise<void>(resolve => setTimeout(resolve, 5000));
                    if (controller.signal.aborted) return;
                    const check = await fetch(`/api/watchlist/analysis/overall?${query}`, {
                        cache: 'no-store', credentials: 'same-origin', signal: controller.signal
                    });
                    const current = await check.json();
                    if (!check.ok || !current.success) throw new Error(current.error || 'Unable to check analysis status');
                    if (controller.signal.aborted) return;
                    setTotal(current.totalJobs);
                    if (current.report) { setReport(current.report); return; }
                }
                if (!controller.signal.aborted) throw new Error('No current report was saved. The previous analysis may have failed or expired. Please try Generate Overall Analysis again.');
                return;
            }
            const data = await res.json();
            if (!res.ok || !data.success) throw new Error(data.error || 'Analysis failed');
            if (!controller.signal.aborted) { setReport(data.report || null); setTotal(data.totalJobs); }
        } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Analysis failed'); }
        finally { if (!controller.signal.aborted) { setRunning(false); setWaiting(false); lock.current = false; } }
    }
    if (!technology) return null;
    const covered = report ? new Set(report.categories.flatMap(c => c.jobIds)).size : 0;
    const topSkills = [...(report?.categories || [])].filter(c => c.jobCount > 0 && !/^other\s*\/\s*unclear$/i.test(c.name.trim())).sort((a,b) => b.jobCount-a.jobCount || a.name.localeCompare(b.name)).slice(0,5);
    return <section className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <div><h3 className="text-base font-bold">Overall Job Analysis Report</h3><p className="text-xs text-slate-500">{technology} · Last {days} days · Top 5 skills</p></div>
            <button type="button" onClick={generate} disabled={loading || running || total === 0} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">{waiting ? 'Checking existing analysis…' : running ? 'Analyzing all jobs…' : 'Generate Overall Analysis'}</button>
        </div>
        <div className="mb-3 grid gap-2 sm:grid-cols-3">
            {[['Total jobs', total ?? '—'], ['Top skills shown', report ? topSkills.length : '—'], ['Analysis coverage', report && report.totalJobs ? `${(covered / report.totalJobs * 100).toFixed(1)}%` : '—']].map(([label,value]) => <div key={label} className="rounded-md bg-white px-3 py-2"><p className="text-xs text-slate-500">{label}</p><p className="mt-0.5 text-lg font-bold">{value}</p></div>)}
        </div>
        {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
        {loading && <p className="text-sm text-slate-500">Loading overall analysis…</p>}
        {running && <p role="status" className="mb-3 text-sm text-blue-700">{waiting ? 'An analysis is already running or its temporary lock has not expired. Checking for a saved report every 5 seconds.' : 'Groq is classifying the selected job set. Keep this page open.'}</p>}
        {!loading && !report && !running && <p className="text-sm text-slate-500">{total === 0 ? 'No saved jobs for this period.' : 'No current overall report. Click Generate Overall Analysis.'}</p>}
        {report && <div className="grid gap-x-5 gap-y-2 lg:grid-cols-2">{topSkills.map((c,i) => <div key={c.name} className="rounded-md border border-slate-200 bg-white p-2.5">
            <div className="flex justify-between gap-2 text-xs"><span className="font-medium">{i+1}. {c.name}</span><span>{c.jobCount} jobs ({c.percentage}%)</span></div>
            <div className="mt-1 h-1.5 rounded-full bg-slate-200"><div className="h-1.5 rounded-full bg-green-500" style={{ width: `${Math.max(0,Math.min(100,c.percentage))}%` }} /></div>
            <details className="mt-1 text-xs text-slate-600"><summary className="cursor-pointer hover:text-blue-600">View matching jobs</summary><div className="max-h-60 overflow-auto">{c.jobIds.map(id => { const job = entries[id]?.job; const url = job && jobUrl(job); return <div key={id} className="border-b py-2">{url ? <a href={url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">{job?.title || 'Untitled job'} ↗</a> : <span>{job?.title || 'Job details unavailable'}</span>}</div>; })}</div></details>
        </div>)}</div>}
        {report && <p className="mt-2 text-xs text-slate-500">Powered by Groq · {report.model} · {new Date(report.analyzedAt).toLocaleString('en-GB', {timeZone:'Asia/Kolkata'})} · Jobs can appear in multiple categories.</p>}
    </section>;
}
