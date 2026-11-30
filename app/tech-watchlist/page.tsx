'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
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

const EMPTY: Store = {
    stacks: [],
    entries: {},
    lastRun: {}
};

// ==========================================
// UTILITY FUNCTIONS
// ==========================================

// Match keyword using regular expression

function matches(text: string, phrase: string) {
    return new RegExp(
        '\\b' +
        phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') +
        '\\b',
        'i'
    ).test(text);
}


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

function JobTitle({ job }: { job: Job }) {
    const url = getJobUrl(job);
    return url ? <a href={url} target="_blank" rel="noopener noreferrer" className="font-medium text-blue-600 hover:underline">{job.title || 'Untitled job'} ↗</a> : <span>{job.title || 'Untitled job'} <small className="text-slate-500">(link unavailable)</small></span>;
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


// Calculate median value

function median(a: number[]) {
    if (!a.length) {
        return null;
    }

    const b = [...a].sort((x, y) => x - y);

    return (
        b[Math.floor((b.length - 1) / 2)] +
        b[Math.ceil((b.length - 1) / 2)]
    ) / 2;
}


// Extract jobs from different API response structures

const btn =
    'rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50';


// ==========================================
// MAIN COMPONENT
// ==========================================

export default function TechWatchlist() {

    // ==========================================
    // STATE MANAGEMENT
    // ==========================================

    const [store, setStore] = useState<Store>(EMPTY);
    const [ready, setReady] = useState(false);
    const [reload, setReload] = useState(0);
    const [days, setDays] = useState(30);
    const [selected, setSelected] = useState('');
    const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
    const [rawSkills, setRawSkills] = useState<Technology[]>([]);

    function toggleGroup(name: string) {
        const group = groupName(name);
        const next = selectedGroups.includes(group) ? selectedGroups.filter(s => s !== group) : [...selectedGroups, group];
        setSelectedGroups(next);
        setSelected(next.includes(group) ? group : next.includes(selected) ? selected : next[next.length - 1] || '');
    }
    const [technologies, setTechnologies] = useState<Technology[]>([]);
    const [adding, setAdding] = useState(false);
    const addLock = useRef(false);
    const [newStack, setNewStack] = useState('');
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [sort, setSort] = useState('jobs');
    const scanLock = useRef(false);

    async function fetchHistory(): Promise<Pick<Store, 'entries' | 'lastRun'>> {
        const entries: Record<string, Entry> = {};
        let lastRun: Record<string, string> = {};
        for (let page = 0; page < 400; page++) {
            const res = await fetch(`/api/watchlist?days=180&page=${page}`, { cache: 'no-store' });
            const data = await res.json();
            if (!res.ok || !data.success || !Array.isArray(data.entries)) throw new Error(data.error || 'Unable to load saved jobs');
            for (const entry of data.entries as Entry[]) {
                const key = keyOf(entry.job);
                const old = entries[key];
                entries[key] = { ...entry, stacks: [...new Set([...(old?.stacks || []), ...(entry.stacks || [])])] };
            }
            lastRun = data.lastRun || {};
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
            try {
                const raw = await fetchTechnologies();
                if (cancelled) return;
                const items = groupTechnologies(raw);
                setRawSkills(raw);
                const history = await fetchHistory();
                if (cancelled) return;
                setTechnologies(items);
                setStore({ ...history, stacks: items.map(item => item.name) });
                const initial = items.find(item => item.name === 'Wix Studio')?.name || items[0]?.name || '';
                setSelected(initial);
                setSelectedGroups(initial ? [initial] : []);
                setReady(true);
            } catch (error) {
                if (!cancelled) setStatus(error instanceof Error ? error.message : 'Unable to load skills.');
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


            // Calculate median hourly budget

            const rate = median(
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


            // Calculate median fixed-price budget

            const fixed = median(
                current.flatMap(e => {
                    const v = numeric(e.job.amount);

                    return v === null ? [] : [v];
                })
            );


            // Calculate median number of applicants

            const applicants = median(
                current.flatMap(e =>
                    typeof e.job.totalApplicants === 'number'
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

    const ordered = rows.filter(r => selectedGroups.includes(r.stack)).sort((a, b) =>
        sort === 'growth'
            ? (b.growth ?? -Infinity) - (a.growth ?? -Infinity)

            : sort === 'rate'
                ? (b.rate ?? -1) - (a.rate ?? -1)

                : sort === 'competition'
                    ? (a.applicants ?? Infinity) -
                      (b.applicants ?? Infinity)

                    : b.current.length - a.current.length
    );


    // ==========================================
    // SELECTED TECHNOLOGY
    // ==========================================

    const active = rows.find(r =>
        r.stack === selected
    );


    // ==========================================
    // SKILL PRIORITY CLASSIFICATION
    // ==========================================

    const skills = (technologies.find(t => t.name === selected)?.categories || [])
        .map(({ name, keywords: terms }) => ({
            name,

            jobs: (active?.current || []).filter(e =>
                terms.some(t =>
                    matches(`${e.job.title || ''} ${e.job.description || ''}`, t)
                )
            )
        }))
        .sort((a, b) =>
            b.jobs.length - a.jobs.length
        );


    // ==========================================
    // REFRESH SAVED JOBS
    // ==========================================

    async function refreshSavedJobs() {
        if (scanLock.current || !ready) return;
        scanLock.current = true;
        setBusy(true);
        try {
            const history = await fetchHistory();
            setStore(old => ({ ...old, ...history }));
            setStatus('Saved MongoDB jobs refreshed.');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Unable to refresh jobs.');
        } finally { scanLock.current = false; setBusy(false); }
    }

    // ADD NEW TECHNOLOGY
    // ==========================================

    async function add() {
        const name = newStack.trim();
        if (!name || addLock.current || !ready || busy) return;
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
            setTechnologies(items);
            setStore(old => ({ ...old, stacks: items.map(item => item.name) }));
            const added = items.find(item => normalize(item.name) === normalize(groupName(name)))?.name || items[0]?.name || '';
            setSelected(added);
            setSelectedGroups(old => Array.from(new Set([...old.filter(g => items.some(item => item.name === g)), ...(added ? [added] : [])])));
            setNewStack('');
            setStatus('Skill saved in MongoDB.');
        } catch (error) {
            setStatus(error instanceof Error ? error.message : 'Unable to add skill.');
        } finally { addLock.current = false; setAdding(false); }
    }

    // ==========================================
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
    return (
                <main className="min-h-screen bg-[#0f173b] px-4 pb-7 pt-32 text-slate-900 md:px-7 md:pt-24">

                  {/* ==========================================
                      PAGE HEADER
                  ========================================== */}

                  <header className="mb-6 flex flex-wrap items-center justify-between gap-4 text-white">
                    <div>
                      <p className="text-sm font-bold tracking-widest text-[#76dc40]">
                        PHOENIX MARKET INTELLIGENCE
                      </p>

                      <h1 className="mt-2 text-3xl font-bold">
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

                  <section className="mb-4 rounded-xl bg-white p-4">
                    <div className="flex flex-wrap items-center gap-3">

                      {/* Date Range */}

                      <select
                        value={days}
                        onChange={e => setDays(Number(e.target.value))}
                        className="rounded-lg border p-2"
                      >
                        <option value={2}>Last 2 days</option>
                        <option value={7}>Last 7 days</option>
                        <option value={30}>Last 30 days</option>
                        <option value={90}>Last 90 days</option>
                      </select>

                      {/* Scan Selected Technology */}

                      <button
                          className={`${btn} bg-blue-600 text-white`}
                          disabled={busy || adding}
                          onClick={() => ready ? refreshSavedJobs() : setReload(v => v + 1)}
                      >
                          {busy ? 'Refreshing…' : 'Refresh saved jobs'}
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
                          className="min-w-0 rounded-lg border p-2"
                        />

                        <button
                          onClick={add}
                          disabled={!ready || busy || adding}
                          className={`${btn} bg-green-600 text-white`}
                        >
                          + Add
                        </button>
                      </div>
                    </div>


                    {/* Quick search: individual database skills; linked group selection */}
                    <div className="mt-4 flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-xs text-slate-600">Quick search:</span>
                      <button type="button" disabled={busy || adding || !rawSkills.length}
                        onClick={() => {
                          if (selectedGroups.length) { setSelectedGroups([]); setSelected(''); }
                          else { setSelectedGroups(store.stacks); setSelected(store.stacks[0] || ''); }
                        }}
                        className={`rounded-full border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${selectedGroups.length ? 'border-red-200 bg-red-50 text-red-600' : 'border-blue-200 bg-blue-50 text-blue-600'}`}>
                        {selectedGroups.length ? 'Deselect all skills' : 'Select all skills'}
                      </button>
                      {rawSkills.map(skill => {
                        const checked = selectedGroups.includes(groupName(skill.name));
                        return <button type="button" key={skill._id} aria-pressed={checked}
                          disabled={busy || adding}
                          onClick={() => toggleGroup(skill.name)}
                          className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${checked ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-blue-50'}`}>
                          {skill.name}
                        </button>;
                      })}
                    </div>

                    {/* Scan Status */}

                    <p className="mt-3 text-xs text-slate-500">
                      {status ||
                        'Jobs are synchronized daily and stored in MongoDB.'}
                    </p>


                  </section>


                  {/* ==========================================
                      SUMMARY STATISTICS
                  ========================================== */}

                  <section className="mb-4 grid gap-3 sm:grid-cols-3">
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
                        className="rounded-xl bg-white p-5"
                      >
                        <p className="text-sm text-slate-500">
                          {label}
                        </p>

                        <p className="mt-2 text-3xl font-bold text-[#0f173b]">
                          {value}
                        </p>
                      </div>
                    ))}
                  </section>


                  {/* ==========================================
                      TECHNOLOGY PERFORMANCE TABLE
                  ========================================== */}

                  <section className="mb-4 rounded-xl bg-white p-4">

                    {/* Section Header and Sorting */}

                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-lg font-bold">
                        Technology performance
                      </h2>

                      <select
                        className="rounded-lg border p-2 text-sm"
                        value={sort}
                        onChange={e => setSort(e.target.value)}
                      >
                        <option value="jobs">Job volume</option>
                        <option value="growth">Observed growth</option>
                        <option value="rate">Hourly budget</option>
                        <option value="competition">Low competition</option>
                      </select>
                    </div>


                    {/* Performance Table */}

                    <div className="overflow-x-auto">
                      <table className="w-full whitespace-nowrap text-left text-sm">

                        {/* Table Header */}

                        <thead className="bg-slate-100 text-slate-600">
                          <tr>
                            {[
                              'Technology',
                              'Jobs',
                              'Previous period',
                              'Growth',
                              'Median $/hr',
                              'Median fixed $',
                              'Median applicants',
                              'Last scan'
                            ].map(h => (
                              <th
                                key={h}
                                className="p-3"
                              >
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>


                        {/* Table Body */}

                        <tbody>
                          {ordered.map(r => (
                            <tr
                              key={r.stack}
                              onClick={() => setSelected(r.stack)}
                              className={`cursor-pointer border-b hover:bg-blue-50 ${
                                selected === r.stack ? 'bg-blue-50' : ''
                              }`}
                            >

                              {/* Technology Name */}

                              <td className="p-3 font-semibold text-blue-700">
                                <button onClick={() => setSelected(r.stack)}>
                                  {r.stack}
                                </button>
                              </td>

                              {/* Current Jobs */}

                              <td className="p-3">
                                {r.current.length}
                              </td>

                              {/* Previous Period Jobs */}

                              <td className="p-3">
                                {r.previous}
                              </td>

                              {/* Growth Percentage */}

                              <td
                                className={`p-3 ${
                                  r.growth !== null && r.growth < 0
                                    ? 'text-red-600'
                                    : 'text-green-700'
                                }`}
                              >
                                {r.growth === null
                                  ? '—'
                                  : `${r.growth.toFixed(1)}%`}
                              </td>

                              {/* Median Hourly Rate */}

                              <td className="p-3">
                                {r.rate?.toFixed(0) ?? '—'}
                              </td>

                              {/* Median Fixed Budget */}

                              <td className="p-3">
                                {r.fixed?.toFixed(0) ?? '—'}
                              </td>

                              {/* Median Applicants */}

                              <td className="p-3">
                                {r.applicants ?? '—'}
                              </td>

                              {/* Last Scan Date */}
                              <td className="p-3 text-xs">
                              {store.lastRun[r.stack]
                                ? new Date(store.lastRun[r.stack])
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

                    <p className="mt-3 text-xs text-slate-500">
                      *Observed counts only; growth is unreliable until both periods
                      have consistent coverage. Budgets are advertised USD values,
                      not earnings. Applicants are not age-adjusted.
                    </p>
                  </section>


                  {/* ==========================================
                      TECHNOLOGY SKILL PRIORITIES
                  ========================================== */}

                  <section className="rounded-xl bg-white p-5">

                    {/* Selected Technology Header */}

                    <h2 className="text-xl font-bold">
                      {selected || 'Select a technology'} — Skill priorities
                    </h2>
                    <p className="mt-1 text-xs text-slate-500">
                      Search skills: {technologies.find(t => t.name === selected)?.aliases.join(', ') || '—'}
                    </p>

                    <p className="mb-5 text-sm text-slate-500">
                      Keyword-based classification of {active?.current.length || 0}{' '}
                      retrieved jobs. Jobs may count in multiple topics.
                    </p>


                    {/* Skill Categories */}

                    {skills.length ? (
                      skills.map((s, i) => (
                        <div
                          key={s.name}
                          className="mb-4"
                        >

                          {/* Skill Name and Job Count */}

                          <div className="mb-1 flex justify-between text-sm">
                            <span className="font-medium">
                              {i + 1}. {s.name}
                            </span>

                            <span>
                              {s.jobs.length} jobs
                            </span>
                          </div>


                          {/* Skill Demand Progress Bar */}

                          <div className="h-2 rounded-full bg-slate-100">
                            <div
                              className="h-2 rounded-full bg-green-500"
                              style={{
                                width: `${
                                  active?.current.length
                                    ? (s.jobs.length / active.current.length) * 100
                                    : 0
                                }%`
                              }}
                            />
                          </div>


                          {/* Matching Jobs */}

                          <details className="mt-1 text-xs text-slate-600">
                            <summary className="cursor-pointer">
                              View matching jobs
                            </summary>

                            {s.jobs.map(e => (
                              <div
                                key={keyOf(e.job)}
                                className="py-1"
                              >
                                <JobTitle job={e.job} />
                              </div>
                            ))}
                          </details>
                        </div>
                      ))
                    ) : (
                      <p className="text-sm text-slate-500">
                        No skill taxonomy configured for this technology.
                        Configure categories on the associated skill documents in MongoDB.
                      </p>
                    )}


                    {/* ==========================================
                        RETRIEVED JOBS
                    ========================================== */}

                    <h3 className="mt-6 font-bold">
                      Retrieved jobs
                    </h3>

                    <div className="mt-2 max-h-80 overflow-auto">
                      {ready && !active?.current.length && <p className="py-3 text-sm text-slate-500">No saved jobs for this selection and date range.</p>}
                      {active?.current.map(e => (
                        <div
                          key={keyOf(e.job)}
                          className="border-b py-3"
                        >

                          {/* Job Title */}

                          <p className="text-sm font-medium">
                            <JobTitle job={e.job} />
                          </p>

                          {/* Job Description */}

                          <p className="mt-1 line-clamp-2 text-xs text-slate-500">
                            {e.job.description}
                          </p>
                        </div>
                      ))}
                    </div>
                  </section>

                </main>
              );
}
