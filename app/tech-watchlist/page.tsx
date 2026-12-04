'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import OverallAnalysis from './OverallAnalysis';
import AnalysisLoader from './AnalysisLoader';
type Technology = { _id: string; name: string; normalizedName: string; active: boolean; aliases: string[]; categories: { name: string; keywords: string[] }[] };

// Group only skills that exist and are active in MongoDB.
const SKILL_GROUPS: Record<string, string[]> = {
    'Wix Studio': ['Wix', 'Velo', 'Wix Studio', 'wix velo'],
    Webflow: ['Relume', 'Finsweet', 'Webflow'],
    GoHighLevel: ['GHL', 'Go High Level', 'GoHighLevel']
};
const normalize = (value: string) => value.trim().toLowerCase();
function groupName(name: string): string {
    return Object.entries(SKILL_GROUPS).find(([label, members]) =>
        [label, ...members].some(member => normalize(member) === normalize(name))
    )?.[0] ?? name;
}
function groupTechnologies(items: Technology[]): Technology[] {
    const groups = new Map<string, Technology>();
    for (const item of items) {
        if (!item.active || !item.name?.trim()) continue;
        const name = groupName(item.name);
        const key = normalize(name);
        const previous = groups.get(key);
        const aliases = Array.from(new Set([
            ...(previous?.aliases || []),
            item.normalizedName || item.name,
            ...(item.aliases || [])
        ].filter(value => typeof value === 'string' && value.trim()).map(normalize)));
        const categories = new Map<string, Technology['categories'][number]>();
        for (const category of [...(previous?.categories || []), ...(item.categories || [])]) {
            if (!category.name) continue;
            const k = normalize(category.name);
            const old = categories.get(k);
            categories.set(k, { name: old?.name || category.name,
                keywords: Array.from(new Set([...(old?.keywords || []), ...(category.keywords || [])])) });
        }
        groups.set(key, { ...item, name, normalizedName: aliases[0] || normalize(name),
            aliases, categories: Array.from(categories.values()) });
    }
    return Array.from(groups.values()).sort((a,b) => a.name.localeCompare(b.name));
}

type Job = {
    id?: string;
    upworkJobId?: string;
    ciphertext?: string;
    url?: string;
    title?: string;
    description?: string;
    publishedDateTime?: string;
    createdDateTime?: string;
    totalApplicants?: number;
    amount?: Money;
    hourlyBudgetMin?: Money;
    hourlyBudgetMax?: Money;
    client?: {
        verificationStatus?: string;
        totalSpent?: Money;
    };
};
type Money = {
    displayValue?: string;
    currency?: string;
};
type Entry = {
    job: Job;
    stacks: string[];
    firstSeen: string;
};
type Store = {
    stacks: string[];
    entries: Record<string, Entry>;
    lastRun: Record<string, string>;
};

// ==========================================
// CONFIGURATION
// ==========================================

const SORT_COLUMNS = [
    { key: 'technology', label: 'Technology' },
    { key: 'jobs', label: 'Jobs' },
    { key: 'previous', label: 'Previous period' },
    { key: 'growth', label: 'Growth' },
    { key: 'rate', label: 'Average $/hr' },
    { key: 'fixed', label: 'Average fixed $' },
    { key: 'applicants', label: 'Average applicants' },
    { key: 'lastScan', label: 'Last scan' },
] as const;
type SortKey = typeof SORT_COLUMNS[number]['key'];

const EMPTY: Store = {
    stacks: [],
    entries: {},
    lastRun: {}
};

// ==========================================
// UTILITY FUNCTIONS
// ==========================================

// Match keyword using regular expression



// Check whether a job is relevant to a technology

// Generate unique job identifier

function getJobUrl(job: Job): string | null {
    if (job.url) {
        try {
            const url = new URL(job.url, 'https://www.upwork.com');
            if (url.protocol === 'https:' && ['upwork.com', 'www.upwork.com'].includes(url.hostname) && /^\/(?:jobs\/|freelance-jobs\/apply\/)/.test(url.pathname)) return url.href;
        } catch { /* use ciphertext fallback */ }
    }
    if (job.ciphertext && /^~[a-zA-Z0-9]+$/.test(job.ciphertext)) return `https://www.upwork.com/jobs/${job.ciphertext}`;
    if (job.id && /^~[a-zA-Z0-9]+$/.test(job.id)) return `https://www.upwork.com/jobs/${job.id}`;
    return null;
}


function keyOf(j: Job) {
    const url = getJobUrl(j);
    const token = url?.match(/~[a-zA-Z0-9]+/);
    if (token) return token[0];
    return (
        j.upworkJobId ||
        j.ciphertext ||
        j.id ||
        j.url ||
        `${j.title}|${j.publishedDateTime || j.createdDateTime}|${j.description}`
    );
}


// Convert monetary value into a number

function numeric(m?: Money) {
    if (
        !m?.displayValue ||
        (m.currency && m.currency.toUpperCase() !== 'USD')
    ) {
        return null;
    }

    const n = Number(
        m.displayValue.replace(/[^0-9.]/g, '')
    );

    return Number.isFinite(n) && n > 0 ? n : null;
}


// Calculate arithmetic mean

function average(a: number[]) {
    return a.length ? a.reduce((sum, value) => sum + value, 0) / a.length : null;
}


// Extract jobs from different API response structures

const btn =
    'rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50';


// ==========================================
// MAIN COMPONENT
// ==========================================

export default function TechWatchlist() {

    // ==========================================
    // STATE MANAGEMENT
    // ==========================================

    const [store, setStore] = useState<Store>(EMPTY);
    const [ready, setReady] = useState(false);
    const [initialLoading, setInitialLoading] = useState(true);
    const [loadingMessage, setLoadingMessage] = useState("Connecting to the database...");
    const [reload, setReload] = useState(0);
    const [days, setDays] = useState(7);
    const [selected, setSelected] = useState('');
    const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
    const [rawSkills, setRawSkills] = useState<Technology[]>([]);

    function toggleGroup(name: string) {
        const group = groupName(name);
        const next = selectedGroups.includes(group) ? selectedGroups.filter(s => s !== group) : [...selectedGroups, group];
        setSelectedGroups(next);
        setSelected(next.includes(group) ? group : next.includes(selected) ? selected : next[next.length - 1] || '');
    }
    const [adding, setAdding] = useState(false);
    const [removing, setRemoving] = useState<string | null>(null);
    const removeLock = useRef(false);
    const addLock = useRef(false);
    const [newStack, setNewStack] = useState('');
    const [busy, setBusy] = useState(false);
    const [refreshMessage, setRefreshMessage] = useState('');
    const [refreshError, setRefreshError] = useState(false);
    const [status, setStatus] = useState('');
    const [sort, setSort] = useState<{ key: SortKey; direction: 'asc' | 'desc' }>({ key: 'jobs', direction: 'desc' });
    function toggleSort(key: SortKey) {
        setSort(old => ({ key, direction: old.key === key ? (old.direction === 'asc' ? 'desc' : 'asc') : (key === 'technology' || key === 'applicants' ? 'asc' : 'desc') }));
    }
    const scanLock = useRef(false);
    const reportRef = useRef<HTMLElement | null>(null);
    const [reportNavigation, setReportNavigation] = useState(0);

    function openTechnologyReport(technology: string) {
        if (!ready || scanLock.current || addLock.current || removeLock.current) return;
        setSelected(technology);
        setReportNavigation(value => value + 1);
    }

    // Scroll only after React has rendered the selected technology's report.
    // The counter also allows repeated clicks on the same technology.
    useEffect(() => {
        if (!reportNavigation) return;
        const frame = requestAnimationFrame(() => {
            reportRef.current?.scrollIntoView({
                behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
                block: 'start'
            });
        });
        return () => cancelAnimationFrame(frame);
    }, [reportNavigation]);

    async function fetchHistory(): Promise<Pick<Store, 'entries' | 'lastRun'>> {
        const entries: Record<string, Entry> = {};
        let lastRun: Record<string, string> = {};
        for (let page = 0; page < 400; page++) {
            const res = await fetch(`/api/watchlist?days=7&page=${page}`, { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok || !data.success || !Array.isArray(data.entries)) throw new Error(data.error || 'Unable to load saved jobs');
            for (const entry of data.entries as Entry[]) {
                const key = keyOf(entry.job);
                const old = entries[key];
                entries[key] = { ...entry, stacks: [...new Set([...(old?.stacks || []), ...(entry.stacks || [])])] };
            }
            for (const [name, timestamp] of Object.entries(data.lastRun || {})) {
                if (typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))) continue;
                const key = normalize(groupName(name));
                if (!lastRun[key] || Date.parse(timestamp) > Date.parse(lastRun[key])) {
                    lastRun[key] = timestamp;
                }
            }
            if (!data.hasMore) return { entries, lastRun };
        }
        throw new Error('Saved history exceeds dashboard page limit.');
    }

    async function fetchTechnologies(): Promise<Technology[]> {
        const response = await fetch('/api/skills?watchlist=true', { cache: 'no-store' });
        const data = await response.json();
        if (!response.ok || !data.success || !Array.isArray(data.skills)) throw new Error(data.error || 'Unable to load database skills.');
        return (data.skills as Technology[]).filter(item => item.active && item.name?.trim()).sort((a, b) => a.name.localeCompare(b.name));
    }

    useEffect(() => {
        let cancelled = false;
        async function load() {
            setInitialLoading(true);
            setStatus('');
            try {
                setLoadingMessage("Retrieving active technologies from MongoDB...");
                const raw = await fetchTechnologies();
                if (cancelled) return;
                const items = groupTechnologies(raw);
                setRawSkills(raw);
                setLoadingMessage("Retrieving saved Upwork job history...");
                const history = await fetchHistory();
                if (cancelled) return;
                setStore({ ...history, stacks: items.map(item => item.name) });
                const initial = items.find(item => item.name === 'Wix Studio')?.name || items[0]?.name || '';
                setSelected(initial);
                setSelectedGroups(initial ? [initial] : []);
                setReady(true);
            } catch (error) {
                if (!cancelled) setStatus(error instanceof Error ? error.message : 'Unable to load skills.');
            } finally {
                if (!cancelled) setInitialLoading(false);
            }
        }
        void load();
        return () => { cancelled = true; };
    }, [reload]);

    // ==========================================
    // DATE RANGE CONFIGURATION
    // ==========================================

    const now = Date.now();

    const duration = days * 86400000;


    // ==========================================
    // TECHNOLOGY PERFORMANCE CALCULATIONS
    // ==========================================

    const rows = useMemo(() =>
        store.stacks.map(stack => {

            // Retrieve all jobs for the technology

            const all = Array.from(new Map(Object.values(store.entries).filter(e =>
                e.stacks.some(name => normalize(groupName(name)) === normalize(stack))
            ).map(e => [keyOf(e.job), e])).values());


            // Extract job publication date

            const time = (e: Entry) =>
                Date.parse(
                    e.job.publishedDateTime ||
                    e.job.createdDateTime ||
                    ''
                );


            // Jobs within the current period

            const current = all.filter(e =>
                time(e) >= now - duration &&
                time(e) <= now
            );


            // Jobs within the previous period

            const previous = all.filter(e =>
                time(e) >= now - 2 * duration &&
                time(e) < now - duration
            );


            // Calculate average hourly budget

            const rate = average(
                current.flatMap(e => {
                    const a = numeric(e.job.hourlyBudgetMin);
                    const b = numeric(e.job.hourlyBudgetMax);

                    return a !== null && b !== null
                        ? [(a + b) / 2]
                        : a !== null
                            ? [a]
                            : b !== null
                                ? [b]
                                : [];
                })
            );


            // Calculate average fixed-price budget

            const fixed = average(
                current.flatMap(e => {
                    const v = numeric(e.job.amount);

                    return v === null ? [] : [v];
                })
            );


            // Calculate average number of applicants

            const applicants = average(
                current.flatMap(e =>
                    typeof e.job.totalApplicants === 'number' && Number.isFinite(e.job.totalApplicants) && e.job.totalApplicants >= 0
                        ? [e.job.totalApplicants]
                        : []
                )
            );


            // Return technology performance data

            return {
                stack,
                current,
                previous: previous.length,

                growth: previous.length
                    ? (
                        (current.length - previous.length) /
                        previous.length
                    ) * 100
                    : null,

                rate,
                fixed,
                applicants
            };
        }),
        [store, now, duration]
    );


    // ==========================================
    // SORT TECHNOLOGY PERFORMANCE
    // ==========================================

    const ordered = rows.filter(r => selectedGroups.includes(r.stack)).sort((a, b) => {
        const value = (r: typeof a): string | number | null => {
            switch (sort.key) {
                case 'technology': return r.stack;
                case 'jobs': return r.current.length;
                case 'previous': return r.previous;
                case 'growth': return r.growth;
                case 'rate': return r.rate;
                case 'fixed': return r.fixed;
                case 'applicants': return r.applicants;
                case 'lastScan': {
                    const timestamp = Date.parse(store.lastRun[normalize(r.stack)] || '');
                    return Number.isFinite(timestamp) ? timestamp : null;
                }
            }
        };
        const x = value(a), y = value(b);
        if (x === null && y !== null) return 1;
        if (y === null && x !== null) return -1;
        const comparison = typeof x === 'string' && typeof y === 'string'
            ? x.localeCompare(y) : typeof x === 'number' && typeof y === 'number' ? x - y : 0;
        return comparison * (sort.direction === 'asc' ? 1 : -1) || a.stack.localeCompare(b.stack);
    });


    // Manual refresh scans the selected technology groups only.
    async function refreshFromUpwork() {
        if (scanLock.current || addLock.current || removeLock.current || !ready || !selectedGroups.length) return;
        const technologies = [...selectedGroups];
        scanLock.current = true;
        setBusy(true);
        setRefreshError(false);
        setStatus('');
        setRefreshMessage(`Scanning ${technologies.join(', ')} on Upwork and saving jobs to MongoDB...`);
        let syncError = '';
        try {
            try {
                const MAX_BATCHES = 30;
                let completed = false;
                for (let batch = 1; batch <= MAX_BATCHES; batch++) {
                    setRefreshMessage(previous => `Batch ${batch}: ${previous.replace(/^Batch \d+: /, '')}`);
                    const response = await fetch('/api/cron/watchlist/refresh', {
                        method: 'POST',
                        credentials: 'same-origin',
                        cache: 'no-store',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ technologies })
                    });
                    const result = await response.json().catch(() => null);
                    if (response.ok && result?.success === true && result?.completed === true) {
                        completed = true;
                        break;
                    }
                    if (response.status === 202 && result?.resumable === true) {
                        const done = Number(result.completedGroups) || 0;
                        const total = Number(result.totalGroups) || 0;
                        const progress = total > 0 ? Math.round(done / total * 100) : 0;
                        setRefreshMessage(`Scanned ${done} of ${total} technology groups (${progress}%). Progress saved. Continuing automatically...`);
                        if (batch === MAX_BATCHES) break;
                        const retry = Number(result.retryAfterSeconds);
                        const seconds = Number.isFinite(retry) ? Math.max(3, retry) : 3;
                        await new Promise<void>(resolve => setTimeout(resolve, seconds * 1000));
                        continue;
                    }
                    throw new Error(result?.error ||
                        (Array.isArray(result?.errors) && result.errors.length ? result.errors.join(' | ') : '') ||
                        result?.message || `Upwork sync not confirmed (HTTP ${response.status}).`);
                }
                if (!completed) throw new Error('Maximum scan batches reached. Progress saved; refresh again to resume.');
            } catch (error) {
                syncError = error instanceof Error ? error.message : 'Upwork sync not confirmed.';
            }

            // Even after a partial or failed scan, reload committed database records.
            setRefreshMessage('Retrieving updated technology performance data from MongoDB...');
            const [raw, history] = await Promise.all([fetchTechnologies(), fetchHistory()]);
            const items = groupTechnologies(raw);
            const names = items.map(item => item.name);
            const valid = new Set(names);
            const allPreviouslySelected = store.stacks.length > 0 &&
                store.stacks.every(name => selectedGroups.includes(name));
            const next = allPreviouslySelected ? names : selectedGroups.filter(name => valid.has(name));
            setRawSkills(raw);
            setStore({ ...history, stacks: names });
            setSelectedGroups(next);
            setSelected(next.includes(selected) ? selected : next[0] || '');
            setRefreshError(Boolean(syncError));
            setStatus(syncError
                ? `Scan not confirmed: ${syncError} Saved database records have been reloaded.`
                : `Selected technology scan completed: ${technologies.join(', ')}. MongoDB updated.`);
        } catch (error) {
            setRefreshError(true);
            const message = error instanceof Error ? error.message : 'Unknown error';
            setStatus(`${syncError ? `Scan not confirmed: ${syncError}. ` : 'Scan completed. '}Dashboard reload failed: ${message}`);
        } finally {
            scanLock.current = false;
            setBusy(false);
            setRefreshMessage('');
        }
    }

    // ADD NEW TECHNOLOGY
    // ==========================================

    async function add() {
        const name = newStack.trim();
        if (!name || addLock.current || scanLock.current || removeLock.current || !ready || busy) return;
        addLock.current = true;
        setAdding(true);
        try {
            const response = await fetch('/api/skills', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, notificationOn: false })
            });
            const data = await response.json();
            if (!response.ok || !data.success) throw new Error(data.error || 'Unable to add skill.');
            const raw = await fetchTechnologies();
            const items = groupTechnologies(raw);
            setRawSkills(raw);
            setStore(old => ({ ...old, stacks: items.map(item => item.name) }));
            const added = items.find(item => normalize(item.name) === normalize(groupName(name)))?.name || items[0]?.name || '';
            setSelected(added);
            setSelectedGroups(old => Array.from(new Set([...old.filter(g => items.some(item => item.name === g)), ...(added ? [added] : [])])));
            setNewStack('');
            setRefreshError(false);
            setStatus('Skill saved in MongoDB.');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Unable to add skill.');
        } finally { addLock.current = false; setAdding(false); }
    }

    // ==========================================
    // Remove an individual technology without deleting historical jobs.
    async function removeTechnology(skill: Technology) {
        if (!ready || scanLock.current || addLock.current || removeLock.current) return;
        if (!window.confirm(`Remove ${skill.name} from tracking? Saved jobs will be retained.`)) return;
        removeLock.current = true;
        setRemoving(skill._id);
        setRefreshError(false);
        setStatus('');
        let committed = false;
        try {
            const response = await fetch('/api/skills', {
                method: 'DELETE', credentials: 'same-origin', cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: skill._id })
            });
            const data = await response.json().catch(() => null);
            if (!response.ok || data?.success !== true) throw new Error(data?.error || `Remove failed (HTTP ${response.status}).`);
            committed = true;
            // Update immediately after the confirmed database write.
            const remaining = rawSkills.filter(item => item._id !== skill._id);
            const names = groupTechnologies(remaining).map(item => item.name);
            const next = selectedGroups.filter(name => names.includes(name));
            setRawSkills(remaining);
            setStore(old => ({ ...old, stacks: names }));
            setSelectedGroups(next);
            setSelected(next.includes(selected) ? selected : next[0] || '');
            setStatus(`${skill.name} removed from tracking. Saved job history retained.`);
            // Reconcile against the current database skill list.
            const fresh = await fetchTechnologies();
            const freshNames = groupTechnologies(fresh).map(item => item.name);
            const freshSelected = next.filter(name => freshNames.includes(name));
            setRawSkills(fresh);
            setStore(old => ({ ...old, stacks: freshNames }));
            setSelectedGroups(freshSelected);
            setSelected(current => freshSelected.includes(current) ? current : freshSelected[0] || '');
        } catch (error) {
            setRefreshError(true);
            setStatus(`${committed ? 'Technology removed, but list reload failed: ' : ''}${error instanceof Error ? error.message : 'Unable to remove technology.'}`);
        } finally {
            removeLock.current = false;
            setRemoving(null);
        }
    }

    // EXPORT JOB HISTORY
    // ==========================================

    function exportData() {

        // Convert stored data into JSON file

        const blob = new Blob(
            [JSON.stringify(store, null, 2)],
            {
                type: 'application/json'
            }
        );
        // Generate temporary download URL
        const url = URL.createObjectURL(blob);
        // Create download anchor
        const a = document.createElement('a');
        a.href = url;
        a.download = 'tech-watchlist-history.json';
        a.click();
        // Release temporary URL
        URL.revokeObjectURL(url);
    }


    // ==========================================
    // CALCULATE TOTAL UNIQUE JOBS
    // ==========================================

    const unique = new Set(
        ordered.flatMap(r =>
            r.current.map(e =>
                keyOf(e.job)
            )
        )
    ).size;


    // ==========================================
    // JSX RETURN BLOCK STARTS HERE
    // ==========================================
    if (initialLoading) return <AnalysisLoader fullScreen title="Loading Tech Stack Watchlist" description={loadingMessage} />;
    return (
                <main className="min-h-screen bg-[#0f173b] px-3 pb-5 pt-28 text-slate-900 md:px-5 md:pt-20">
                  {busy && <AnalysisLoader fullScreen title="Refreshing from Upwork" description={refreshMessage} />}
                  {removing !== null && <AnalysisLoader fullScreen title="Removing Technology" description="Updating the active technology list in MongoDB. Saved job history is retained." />}
                  {adding && <AnalysisLoader fullScreen title="Adding Technology" description="Saving the technology and updating the dashboard." />}

                  {/* ==========================================
                      PAGE HEADER
                  ========================================== */}

                  <header className="mb-3 flex flex-wrap items-center justify-between gap-2 text-white">
                    <div>
                      <p className="text-sm font-bold tracking-widest text-[#76dc40]">
                        PHOENIX MARKET INTELLIGENCE
                      </p>

                      <h1 className="mt-1 text-2xl font-bold">
                        Tech Stack Watchlist
                      </h1>

                      <p className="mt-1 text-sm text-slate-300">
                        Track freelance demand, budgets and skill priorities.
                      </p>
                    </div>

                    <a
                      href="/upwork-jobs"
                      className="rounded-lg border border-slate-500 px-4 py-2 text-sm"
                    >
                      ← Job Monitoring
                    </a>
                  </header>


                  {/* ==========================================
                      FILTERS AND ACTION BUTTONS
                  ========================================== */}

                  <section className="mb-3 rounded-lg bg-white p-3">
                    <div className="flex flex-wrap items-center gap-3">

                      {/* Date Range */}

                      <select
                        value={days}
                        disabled={busy || adding || removing !== null}
                        onChange={e => setDays(Number(e.target.value))}
                        className="rounded-lg border px-2 py-1.5"
                      >
                        <option value={2}>Last 2 days</option>
                        <option value={7}>Last 7 days</option>
                        <option value={30}>Last 30 days</option>
                      </select>

                      {/* Manual scan of selected technology groups */}
                      <button
                          type="button"
                          className={`${btn} bg-blue-600 text-white hover:bg-blue-700`}
                          disabled={busy || adding || removing !== null || (ready && !selectedGroups.length)}
                          onClick={() => ready ? void refreshFromUpwork() : setReload(v => v + 1)}
                      >
                          {busy ? 'Syncing Upwork…' : ready ? 'Refresh Data' : 'Retry loading dashboard'}
                      </button>

                      {/* Export History */}

                      <button
                        onClick={exportData}
                        className={`${btn} border border-green-600 text-green-700`}
                      >
                        Export history
                      </button>

                      {/* Add New Technology */}

                      <div className="ml-auto flex gap-2">
                        <input
                          value={newStack}
                          onChange={e => setNewStack(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              add();
                            }
                          }}
                          placeholder="Add technology"
                          className="min-w-0 rounded-lg border px-2 py-1.5"
                        />

                        <button
                          onClick={add}
                          disabled={!ready || busy || adding || removing !== null}
                          className={`${btn} bg-green-600 text-white`}
                        >
                          + Add
                        </button>
                      </div>
                    </div>


                    {/* Quick search: individual database skills; linked group selection */}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-xs text-slate-600">Quick search:</span>
                      <button type="button" disabled={busy || adding || removing !== null || !rawSkills.length}
                        onClick={() => {
                          if (selectedGroups.length) { setSelectedGroups([]); setSelected(''); }
                          else { setSelectedGroups(store.stacks); setSelected(store.stacks[0] || ''); }
                        }}
                        className={`rounded-full border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${selectedGroups.length ? 'border-red-200 bg-red-50 text-red-600' : 'border-blue-200 bg-blue-50 text-blue-600'}`}>
                        {selectedGroups.length ? 'Deselect all skills' : 'Select all skills'}
                      </button>
                      {rawSkills.map(skill => {
                        const checked = selectedGroups.includes(groupName(skill.name));
                        return (
                          <span key={skill._id} className={`inline-flex items-center overflow-hidden rounded-full border text-xs font-medium transition-colors ${checked ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 bg-white text-slate-700'}`}>
                            <button type="button" aria-pressed={checked}
                              disabled={busy || adding || removing !== null}
                              onClick={() => toggleGroup(skill.name)}
                              className={`py-1 pl-2.5 pr-1.5 disabled:opacity-50 ${checked ? 'hover:bg-blue-700' : 'hover:bg-blue-50'}`}>
                              {skill.name}
                            </button>
                            <button type="button" title={`Remove ${skill.name} from tracking`}
                              aria-label={`Remove ${skill.name}`}
                              disabled={!ready || busy || adding || removing !== null}
                              onClick={() => void removeTechnology(skill)}
                              className={`mr-1 inline-flex h-4 w-4 items-center justify-center rounded-full text-sm font-bold leading-none disabled:opacity-50 ${checked ? 'bg-white/20 text-white hover:bg-red-600' : 'bg-red-50 text-red-600 hover:bg-red-100'}`}>
                              {removing === skill._id ? '…' : '×'}
                            </button>
                          </span>
                        );
                      })}
                    </div>

                    {/* Scan Status */}

                    <p role="status" className={`mt-2 text-xs ${refreshError ? 'text-red-600' : 'text-slate-500'}`}>
                      {status ||
                        'Automatic scan: daily at 9:00 AM IST. Manual refresh scans selected technologies and saves to MongoDB.'}
                    </p>


                  </section>


                  {/* ==========================================
                      SUMMARY STATISTICS
                  ========================================== */}

                  <section className="mb-3 grid gap-2 sm:grid-cols-3">
                    {[
                      [
                        'Technologies tracked',
                        store.stacks.length
                      ],
                      [
                        'Unique jobs in period',
                        unique
                      ],
                      [
                        'Technologies with jobs',
                        ordered.filter(r => r.current.length > 0).length
                      ]
                    ].map(([label, value]) => (
                      <div
                        key={label}
                        className="rounded-lg bg-white px-4 py-3"
                      >
                        <p className="text-sm text-slate-500">
                          {label}
                        </p>

                        <p className="mt-1 text-2xl font-bold text-[#0f173b]">
                          {value}
                        </p>
                      </div>
                    ))}
                  </section>


                  {/* ==========================================
                      TECHNOLOGY PERFORMANCE TABLE
                  ========================================== */}

                  <section className="mb-3 rounded-lg bg-white p-3">

                    {/* Section Header and Sorting */}

                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-lg font-bold">
                        Technology performance
                      </h2>

                      <div className="flex items-center gap-2">
                        <select aria-label="Sort by" className="rounded-lg border px-2 py-1.5 text-sm" value={sort.key}
                          onChange={e => { const key = e.target.value as SortKey; setSort({ key, direction: key === 'technology' || key === 'applicants' ? 'asc' : 'desc' }); }}>
                          {SORT_COLUMNS.map(column => <option key={column.key} value={column.key}>{column.label}</option>)}
                        </select>
                        {/* <button type="button" className={`${btn} border border-slate-300`} onClick={() => toggleSort(sort.key)} aria-label="Reverse sort direction">
                          {sort.direction === 'asc' ? '↑ Ascending' : '↓ Descending'}
                        </button> */}
                      </div>
                    </div>


                    {/* Performance Table */}

                    <div className="overflow-x-auto">
                      <table className="w-full whitespace-nowrap text-left text-xs">

                        {/* Table Header */}

                        <thead className="bg-slate-100 text-slate-600">
                          <tr>
                            {SORT_COLUMNS.map(column => (
                              <th key={column.key} scope="col" aria-sort={sort.key === column.key ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'} className="px-3 py-2">
                                <button type="button" onClick={() => toggleSort(column.key)} className={`inline-flex items-center gap-1 text-left font-semibold hover:text-blue-700 ${sort.key === column.key ? 'text-blue-700' : ''}`}>
                                  {column.label}
                                  <span aria-hidden="true" className={sort.key === column.key ? 'text-blue-700' : 'text-slate-400'}>{sort.key === column.key ? (sort.direction === 'asc' ? '↑' : '↓') : '↕'}</span>
                                </button>
                              </th>
                            ))}
                          </tr>
                        </thead>


                        {/* Table Body */}

                        <tbody>
                          {ordered.map(r => (
                            <tr
                              key={r.stack}
                              onClick={() => openTechnologyReport(r.stack)}
                              className={`cursor-pointer border-b hover:bg-blue-50 ${
                                selected === r.stack ? 'bg-blue-50' : ''
                              }`}
                            >

                              {/* Technology Name */}

                              <td className="px-3 py-2 font-semibold text-blue-700">
                                <a
                                  href="#overall-job-analysis"
                                  aria-label={`View Overall Job Analysis Report for ${r.stack}`}
                                  className="hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
                                  onClick={event => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    openTechnologyReport(r.stack);
                                  }}
                                >
                                  {r.stack}
                                </a>
                              </td>

                              {/* Current Jobs */}

                              <td className="px-3 py-2">
                                {r.current.length}
                              </td>

                              {/* Previous Period Jobs */}

                              <td className="px-3 py-2">
                                {r.previous}
                              </td>

                              {/* Growth Percentage */}

                              <td
                                className={`px-3 py-2 ${
                                  r.growth !== null && r.growth < 0
                                    ? 'text-red-600'
                                    : 'text-green-700'
                                }`}
                              >
                                {r.growth === null
                                  ? '-'
                                  : `${r.growth.toFixed(1)}%`}
                              </td>

                              {/* Average Hourly Rate */}

                              <td className="px-3 py-2">
                                {r.rate?.toFixed(2) ?? '-'}
                              </td>

                              {/* Average Fixed Budget */}

                              <td className="px-3 py-2">
                                {r.fixed?.toFixed(2) ?? '-'}
                              </td>

                              {/* Average Applicants */}

                              <td className="px-3 py-2">
                                {r.applicants?.toFixed(1) ?? '-'}
                              </td>

                              {/* Last Scan Date */}
                              <td className="px-3 py-2 text-xs">
                              {store.lastRun[normalize(r.stack)]
                                ? new Date(store.lastRun[normalize(r.stack)])
                                    .toLocaleString('en-GB', {
                                      day: '2-digit',
                                      month: '2-digit',
                                      year: 'numeric',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                      second: '2-digit',
                                      hour12: true,
                                      timeZone: "Asia/Kolkata"
                                    })
                                    .toUpperCase()
                                : 'Not scanned'}
                            </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>


                    {/* Table Disclaimer */}

                    <p className="mt-2 text-xs text-slate-500">
                      *Observed counts only; growth is unreliable until both periods
                      have consistent coverage. Budgets are advertised USD values,
                      not earnings. Applicants are not age-adjusted.
                    </p>
                  </section>


                  {/* ==========================================
                      TECHNOLOGY SKILL PRIORITIES
                  ========================================== */}

                  {selected && (
                    <section
                      id="overall-job-analysis"
                      ref={reportRef}
                      aria-label={`${selected} Overall Job Analysis Report`}
                      className="mb-3 scroll-mt-28 rounded-lg bg-white p-3 md:scroll-mt-24"
                    >
                      <h2 className="mb-3 text-lg font-bold">
                        {selected} - Skill priorities
                      </h2>
                      <OverallAnalysis
                        key={`${selected}-${days}`}
                        technology={selected}
                        days={days}
                        entries={store.entries}
                        refreshKey={store.entries}
                      />
                    </section>
                  )}

                </main>
              );
}
