'use client';

import { Fragment as DailyRows, useEffect, useMemo, useRef, useState } from 'react';
import { groupDays, dailyBudgets, jobUrl, dateKey, groupName } from '@/lib/watchlist-analysis/shared';
import OverallAnalysis from './OverallAnalysis';
import AnalysisLoader from './AnalysisLoader';
import type { Entry, Report } from '@/lib/watchlist-analysis/shared';

type SortKey = 'date' | 'matches' | 'unique' | 'hourly' | 'fixed';
type SortDirection = 'asc' | 'desc';

type Props = { technology: string; aliases: string[]; days: number; entries: Record<string, Entry>; refreshKey: unknown };
function csvCell(value: unknown) {
    let text = value == null ? '' : String(value);
    // Prevent spreadsheet formula injection from job titles and AI categories.
    if (/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
}
// A job may appear in more than one AI category.
function categoryTotal(report?: Report): number | null {
    return report ? report.categories.reduce((sum, category) => sum + category.jobCount, 0) : null;
}

const usd = (n: number | null) => n == null ? '-' : `$${n.toFixed(2)}`;

export default function DailyAnalysisTable({ technology, aliases, days, entries, refreshKey }: Props) {
    const [sort, setSort] = useState<{ key: SortKey; direction: SortDirection }>({ key: 'date', direction: 'desc' });
    function toggleSort(key: SortKey) {
        setSort(prev => ({ key, direction: prev.key === key && prev.direction === 'desc' ? 'asc' : 'desc' }));
    }
    const [reports, setReports] = useState<Report[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [running, setRunning] = useState(false);
    const [progress, setProgress] = useState('');
    const [showAllSkills, setShowAllSkills] = useState<string[]>([]);
    const [selectedSkills, setSelectedSkills] = useState<Record<string, string>>({});
    useEffect(() => { setShowAllSkills([]); setSelectedSkills({}); }, [technology, days]);
    const manual = useRef<AbortController | null>(null);
    const lock = useRef(false);
    useEffect(() => {
        setRunning(false); setProgress(''); lock.current = false;
        return () => { manual.current?.abort(); };
    }, [technology, days, refreshKey]);

    useEffect(() => {
        setReports([]); setError('');
        if (!technology) { setLoading(false); return; }
        const controller = new AbortController();
        setLoading(true);
        fetch(`/api/watchlist/analysis?${new URLSearchParams({ technology, days: String(days) })}`, { cache: 'no-store', signal: controller.signal })
            .then(async response => {
                const data = await response.json();
                if (!response.ok || !data.success) throw new Error(data.error || 'Cannot load analysis');
                if (!controller.signal.aborted) setReports(data.reports || []);
            })
            .catch((e: unknown) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load reports'); })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [technology, days, refreshKey]);

    const groups = useMemo(() => groupDays(Object.values(entries), technology, days), [entries, technology, days]);
    const rows = useMemo(() => {
        const map = new Map(groups.map(g => [g.date, { date: g.date, totalJobs: g.jobs.length, ...dailyBudgets(g.jobs), report: undefined as Report | undefined }]));
        for (const report of reports) {
            if (groupName(report.technology) !== groupName(technology)) continue;
            const old = map.get(report.analysisDate);
            if (old) old.report = report;
            else map.set(report.analysisDate, { date: report.analysisDate, totalJobs: report.totalJobs, averageHourly: report.averageHourly, averageFixed: report.averageFixed, report });
        }
        const values = [...map.values()];
        const numericValue = (row: typeof values[number]): number | null => {
            switch (sort.key) {
                case 'matches': return categoryTotal(row.report);
                case 'unique': return row.totalJobs;
                case 'hourly': return row.averageHourly;
                case 'fixed': return row.averageFixed;
                default: return null;
            }
        };
        const direction = sort.direction === 'asc' ? 1 : -1;
        return values.sort((a, b) => {
            if (sort.key === 'date') return direction * a.date.localeCompare(b.date);
            const av = numericValue(a), bv = numericValue(b);
            // Missing budgets or analysis results always appear last.
            const aMissing = av == null || !Number.isFinite(av);
            const bMissing = bv == null || !Number.isFinite(bv);
            if (aMissing !== bMissing) return aMissing ? 1 : -1;
            if (av != null && bv != null && !aMissing && !bMissing && av !== bv) return direction * (av - bv);
            return b.date.localeCompare(a.date);
        });
    }, [groups, reports, technology, sort]);

    async function manualAnalysis() {
        if (lock.current || !technology || !groups.length || loading) return;
        lock.current = true;
        const controller = new AbortController();
        manual.current = controller;
        setRunning(true); setError('');
        let completed = 0;
        try {
            // The server checks sourceHash and reuses unchanged reports.
            // Request one day at a time to avoid oversized function executions.
            for (const group of groups) {
                if (controller.signal.aborted) break;
                setProgress(`Analyzing ${completed + 1}/${groups.length} - ${group.date}…`);
                const response = await fetch('/api/watchlist/analysis/manual', {
                    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ technology, date: group.date }), signal: controller.signal
                });
                const data = await response.json();
                if (!response.ok || !data.success || !data.report) throw new Error(`${group.date}: ${data.error || 'Analysis failed'}`);
                if (controller.signal.aborted) break;
                const report = data.report as Report;
                setReports(previous => [...previous.filter(r => r.analysisDate !== report.analysisDate), report]);
                completed++;
            }
            if (!controller.signal.aborted) setProgress(`Completed ${completed}/${groups.length} daily reports.`);
        } catch (e) {
            if (!controller.signal.aborted) { setError(e instanceof Error ? e.message : 'Manual analysis failed'); setProgress(`${completed}/${groups.length} reports completed. Click Manual Analysis to retry.`); }
        } finally {
            if (!controller.signal.aborted) setRunning(false);
            if (manual.current === controller) lock.current = false;
        }
    }

    function exportCSV() {
        const headers = ['Technology', 'Date (IST)', 'Total jobs (category sum)', 'Unique jobs that day', 'Average USD/hr', 'Average fixed USD', 'Analysis report', 'Report status', 'Jobs covered by report', 'Matching job titles and links'];
        const records = rows.map(row => [technology, row.date, categoryTotal(row.report), row.totalJobs, row.averageHourly, row.averageFixed,
            row.report?.categories.map((c, i) => `${i + 1}. ${c.name}: ${c.jobCount} jobs (${c.percentage}%)`).join('\n') || 'Awaiting Gemini analysis',
            !row.report ? 'Pending' : row.report.totalJobs !== row.totalJobs ? 'Job count changed' : row.date === dateKey(new Date()) ? 'Provisional' : 'Analyzed',
            row.report?.totalJobs ?? '',
            row.report?.categories.map(c => `${c.name}:\n${c.jobIds.map(id => { const j = entries[id]?.job; return j ? `${j.title || 'Untitled job'}${jobUrl(j) ? ' | ' + jobUrl(j) : ''}` : id; }).join('\n')}`).join('\n\n') || ''
        ]);
        const csv = [headers, ...records].map(record => record.map(csvCell).join(',')).join('\r\n');
        const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8;' }));
        const a = document.createElement('a');
        a.href = url; a.download = `${technology.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-daily-analysis-${days}days-${dateKey(new Date())}.csv`;
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    return (
        <section className="rounded-xl bg-white p-4">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h2 className="text-lg font-bold">{technology || 'Select a technology'} - Skill priorities</h2>
                    <p className="mt-1 text-xs text-slate-500">Search skills: {aliases.join(', ') || '-'}</p>
                    <p className="text-sm text-slate-500">Daily AI-based classification of retrieved jobs. Jobs may count in multiple topics.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={!technology || !groups.length || loading || running} onClick={manualAnalysis} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">{running ? 'Analyzing…' : 'Manual Analysis'}</button>
                    <button type="button" disabled={!technology || !rows.length || loading || running} onClick={exportCSV} className="rounded-lg border border-green-600 px-4 py-2 text-sm font-semibold text-green-700 hover:bg-green-50 disabled:opacity-50">Export to CSV</button>
                </div>
            </div>
            {loading && technology && <div className="mb-4"><AnalysisLoader title="Loading Daily Analysis" description={`Retrieving saved AI reports for ${technology}.`} /></div>}
            {running && <div className="mb-4"><AnalysisLoader title="Generating Daily Analysis" description={progress || `Analyzing jobs for ${technology}...`} /></div>}
            {!running && progress && <p role="status" className="mb-3 rounded-lg bg-blue-50 p-3 text-sm text-blue-700">{progress}</p>}
            {error && <p role="alert" className="mb-3 text-sm text-red-600">{error}</p>}
            <OverallAnalysis key={`${technology}:${days}`} technology={technology} days={days} entries={entries} refreshKey={refreshKey} />
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-baseline gap-2"><h3 className="text-base font-bold">Daily Analysis Report</h3><span className="text-xs text-slate-500">{rows.length} days · {rows.filter(r => r.report).length} analyzed</span></div>
            </div>
            <div className="max-h-[65vh] overflow-auto rounded-lg border border-slate-200">
                <table className="w-full min-w-[820px] text-left text-sm">
                    <thead className="sticky top-0 z-10 bg-[#0F173B] text-xs text-white">
                        <tr className="border-b border-[#263252] bg-[#0F173B] text-white">
                            {([
                                { label: 'Date', key: 'date' },
                                { label: 'Skill matches / unique jobs', key: 'matches' },
                                { label: 'Avg. $/hr', key: 'hourly' },
                                { label: 'Avg. fixed $', key: 'fixed' },
                                { label: 'Analysis report', key: null }
                            ] as { label: string; key: SortKey | null }[]).map(({ label, key }) => {
                                const active = key === sort.key || (key === 'matches' && sort.key === 'unique');
                                const sortButton = (field: SortKey, text: string) => (
                                    <button type="button" onClick={() => toggleSort(field)}
                                        title={`Sort by ${text}`}
                                        className={`inline-flex items-center gap-1 rounded-sm hover:text-[#76dc40] focus-visible:outline-2 focus-visible:outline-white ${sort.key === field ? 'text-[#76dc40]' : 'text-white'}`}>
                                        {text}<span aria-hidden="true">{sort.key === field ? (sort.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
                                    </button>
                                );
                                return <th key={label} scope="col" aria-sort={key ? (active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none') : undefined} className="px-3 py-2.5 whitespace-nowrap">
                                    {key === 'matches' ? <div className="flex items-center gap-1.5">{sortButton('matches', 'Skill matches')}<span aria-hidden="true">/</span>{sortButton('unique', 'unique jobs')}</div> : key ? sortButton(key, label) : label}
                                </th>;
                            })}</tr></thead>
                    <tbody>{rows.map(row => {
                        const categories = [...(row.report?.categories || [])].sort((a,b) => b.jobCount-a.jobCount || a.name.localeCompare(b.name));
                        const all = showAllSkills.includes(row.date);
                        const visible = all ? categories : categories.slice(0,5);
                        const stale = row.report && row.report.totalJobs !== row.totalJobs;
                        return <DailyRows key={row.date}>
                            <tr className="border-y border-[#C7D7ED] bg-[#E0EAF8] text-[#0F173B] transition-colors hover:bg-[#D4E2F5]">
                                <td className="whitespace-nowrap px-3 py-2 font-bold text-[#0F173B]">{row.date.split('-').reverse().join('-')}{row.date === dateKey(new Date()) && <span className="ml-2 text-[10px] font-normal text-slate-500">Provisional</span>}</td>
                                <td className="px-3 py-2 tabular-nums"><strong>{categoryTotal(row.report) ?? '-'}</strong><span className="text-slate-500"> / {row.totalJobs}</span></td>
                                <td className="px-3 py-2 tabular-nums">{usd(row.averageHourly)}</td>
                                <td className="px-3 py-2 tabular-nums">{usd(row.averageFixed)}</td>
                                <td className="px-3 py-2">
                                    {row.report ? <div className="flex items-center justify-between gap-3"><div className="min-w-0"><span className="text-xs font-medium text-green-700">{categories.length} skills</span>{stale && <span className="ml-2 text-xs text-amber-700">Refresh needed</span>}<p className="max-w-[380px] truncate text-xs text-slate-500">{categories.slice(0,2).map(c => c.name).join(' · ')}</p></div></div> : <span className="text-xs text-slate-500">{loading ? 'Loading…' : 'Awaiting Gemini analysis'}</span>}
                                </td>
                            </tr>
                            {row.report && <tr className="border-b border-slate-200 bg-slate-50"><td colSpan={5} className="px-4 py-3">
                                {stale && <p className="mb-2 text-xs text-amber-700">Report covers {row.report.totalJobs} jobs; refresh analysis to include changes.</p>}
                                <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                                    <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-2.5">
                                        <h4 className="mb-2 text-sm font-semibold">Skill details</h4>
                                        <div className="flex flex-nowrap gap-1.5 overflow-x-auto pb-1">
                                            {visible.map((c, i) => {
                                                const selected = selectedSkills[row.date] === c.name;
                                                return (
                                                    <button key={c.name} type="button" aria-pressed={selected}
                                                        onClick={() => setSelectedSkills(prev => ({ ...prev, [row.date]: selected ? '' : c.name }))}
                                                        className={`min-w-[100px] flex-1 rounded-md border p-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ${selected ? 'border-blue-600 bg-blue-50 ring-1 ring-blue-600' : 'border-slate-200 bg-white hover:border-green-500 hover:bg-green-50'}`}>
                                                        <span className="block min-h-8 text-[11px] leading-4 font-semibold break-words">{i + 1}. {c.name}</span>
                                                        <span className="mt-0.5 block text-lg font-bold tabular-nums text-[#0f173b]">{c.jobCount}<span className="ml-1 text-xs font-normal text-slate-500">{c.jobCount === 1 ? 'job' : 'jobs'}</span></span>
                                                        <span className="block text-[10px] text-green-700">{c.percentage}% demand</span>
                                                        <span className="mt-0.5 block text-[10px] text-blue-600">{selected ? 'Hide jobs ↑' : 'View jobs →'}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                        {categories.length > 5 && <button type="button" className="mt-1 text-xs font-medium text-blue-700 hover:underline" onClick={() => setShowAllSkills(prev => prev.includes(row.date) ? prev.filter(d => d !== row.date) : [...prev, row.date])}>{all ? 'Show top 5 only' : `Show all ${categories.length} skills`}</button>}
                                    </div>
                                    {visible.length > 0 && <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-2.5">
                                        <h4 className="text-sm font-semibold">Skill demand chart</h4>
                                        <p className="mb-2 text-xs text-slate-500">Number of matching jobs</p>
                                        <div className="overflow-x-auto">
                                            {(() => {
                                                const max = Math.max(1, ...visible.map(c => c.jobCount));
                                                const step = Math.max(1, Math.ceil(max / 4));
                                                const ceiling = Math.ceil((max + Math.max(1, max * 0.15)) / step) * step;
                                                const ticks = Array.from({length: ceiling / step + 1}, (_, i) => i * step);
                                                return <div className="relative pl-9 pt-3" style={{minWidth: Math.max(280, visible.length * 72 + 36)}}>
                                                    <div className="relative h-32 border-b border-l border-slate-300">
                                                        {ticks.map(tick => <div key={tick} className="pointer-events-none absolute inset-x-0 border-t border-slate-100" style={{bottom: `${tick / ceiling * 100}%`}}><span className="absolute right-full mr-2 -translate-y-1/2 text-[10px] tabular-nums text-slate-500">{tick}</span></div>)}
                                                        <div className="absolute inset-0 grid gap-2 px-2" style={{gridTemplateColumns: `repeat(${visible.length}, minmax(0, 1fr))`}}>
                                                            {visible.map(c => <div key={c.name} className="relative flex h-full items-end justify-center" title={`${c.name}: ${c.jobCount} matching jobs (${c.percentage}%)`}><div className={`relative w-3/5 max-w-12 rounded-t ${selectedSkills[row.date] === c.name ? 'bg-blue-600' : 'bg-green-500'}`} style={{height: `${c.jobCount / ceiling * 100}%`}}><span className="absolute bottom-full left-1/2 mb-1 -translate-x-1/2 whitespace-nowrap text-center text-xs font-semibold tabular-nums leading-none">{c.jobCount}</span></div></div>)}
                                                        </div>
                                                    </div>
                                                    <div className="grid gap-2 px-2 pt-2" style={{gridTemplateColumns: `repeat(${visible.length}, minmax(0, 1fr))`}}>{visible.map(c => <div key={c.name} className="break-words text-center text-[11px] leading-4 text-slate-600">{c.name}</div>)}</div>
                                                </div>;
                                            })()}
                                        </div>
                                        <p className="mt-1 text-center text-[10px] text-slate-500">Jobs may appear in multiple skills.</p>
                                    </div>}
                                </div>
                                        {(() => {
                                            const skill = visible.find(c => c.name === selectedSkills[row.date]);
                                            if (!skill) return null;
                                            return <div className="mt-2 rounded-lg border border-blue-200 bg-blue-50/40 p-3">
                                                <div className="mb-2 flex items-center justify-between gap-2">
                                                    <h5 className="text-sm font-semibold">{skill.name} - {skill.jobCount} matching {skill.jobCount === 1 ? 'job' : 'jobs'}</h5>
                                                    <button type="button" className="text-xs text-blue-700 hover:underline" onClick={() => setSelectedSkills(prev => ({...prev, [row.date]: ''}))}>Close</button>
                                                </div>
                                                <div className="max-h-52 overflow-auto" aria-label={`${skill.name} matching jobs`}>
                                                    {[...new Set(skill.jobIds)].map(id => {
                                                        const j = entries[id]?.job;
                                                        const url = j && jobUrl(j);
                                                        return <div key={id} className="border-b border-slate-200 py-2 last:border-0">
                                                            {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="text-xs font-semibold text-blue-600 hover:underline">{j?.title || 'Untitled job'} ↗</a> : <span className="text-xs font-medium">{j?.title || 'Job details unavailable'}</span>}
                                                            {j?.description && <p className="mt-1 text-xs leading-5 text-slate-600">{j.description}</p>}
                                                        </div>;
                                                    })}
                                                    {!skill.jobIds.length && <p className="text-xs text-slate-500">No matching job IDs saved.</p>}
                                                </div>
                                            </div>;
                                        })()}
                                {!categories.length && <p className="text-xs text-slate-500">No categories identified.</p>}
                            </td></tr>}
                        </DailyRows>;
                    })}</tbody>
                </table>
            </div>
            {!rows.length && !loading && <p className="py-5 text-sm text-slate-500">No saved jobs in this period.</p>}
            <p className="mt-3 text-xs text-slate-500">Publication dates in Asia/Kolkata. Daily budgets are arithmetic means of available advertised USD budgets. Total jobs (category sum) counts all category memberships, including overlaps. Unique jobs are counted once. Chart counts and budgets remain based on the original job set.</p>
        </section>
    );
}
