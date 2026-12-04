
import { NextRequest } from 'next/server';
import { GET as getJobs } from '@/app/api/freelancer/jobs/route';
import { POST as permissions } from '@/app/api/my-permissions/route';
import { connectDB } from '@/lib/mongodb';
import mongoose from 'mongoose';
import { randomUUID, createHash } from 'node:crypto';
import Skill from '@/lib/models/Skill';

// ==========================================
// CONFIGURATION
// ==========================================

export const PATH =
    '/tech-watchlist/freelancer-watchlist';

const LOOKBACK_DAYS = 60;
const PAGE_SIZE = 50;
const MAX_PAGES = 500;

const MAX_SYNC_TIME_MS = 190000;
const LOCK_DURATION_MS = 330000;

const REQUEST_TIMEOUT_MS = 23000;
const REQUEST_DELAY_MS = 1000;

const MAX_ATTEMPTS = 3;
const TOTAL_COUNT_TOLERANCE = 1;
const RETRY_DELAY_MS = 2000;

const sleep = (ms: number) =>
    new Promise(resolve => setTimeout(resolve, ms));

// ==========================================
// AUTHORIZATION
// ==========================================

export async function authorize(req: NextRequest) {

    const res = await permissions(
        new NextRequest(
            new URL('/api/my-permissions', req.url),
            {
                method: 'POST',

                headers: {
                    'Content-Type': 'application/json',
                    cookie: req.headers.get('cookie') || ''
                },

                body: JSON.stringify({
                    path: PATH
                })
            }
        )
    );

    const data = await res.json();

    return (
        res.ok &&
        data.allowed === true &&
        Array.isArray(data.pages) &&
        data.pages.some(
            (p: { path?: string }) => p.path === PATH
        )
    )
        ? String(data.userId)
        : null;
}

export function sameOrigin(req: NextRequest) {

    return (
        req.headers.get('origin') ===
        req.nextUrl.origin
    );
}

// ==========================================
// DATABASE COLLECTIONS
// ==========================================

export async function collections() {

    await connectDB();

    const db = mongoose.connection.db!;

    const jobs = db.collection(
        'freelancer_watchlist_jobs'
    );

    const state = db.collection(
        'freelancer_watchlist_sync_state'
    );

    const reports = db.collection(
        'freelancer_technology_analysis'
    );

    await Promise.all([

        jobs.createIndex(
            { projectId: 1 },
            { unique: true }
        ),

        jobs.createIndex({
            publishedDateTime: -1,
            projectId: 1
        }),

        state.createIndex(
            { key: 1 },
            { unique: true }
        ),

        reports.createIndex(
            { key: 1 },
            { unique: true }
        )

    ]);

    return {
        jobs,
        state,
        reports
    };
}

// ==========================================
// TECHNOLOGY GROUPS
// ==========================================

const norm = (s: string) =>
    s.trim().toLowerCase();

const aliases: Record<string, string[]> = {

    'Wix Studio': [
        'wix',
        'velo',
        'wix studio',
        'wix velo'
    ],

    Webflow: [
        'relume',
        'finsweet',
        'webflow'
    ],

    GoHighLevel: [
        'ghl',
        'go high level',
        'gohighlevel'
    ]
};

export function groupName(s: string) {

    return Object.keys(aliases).find(
        key =>
            aliases[key].includes(norm(s))
    ) || s.trim();
}

export async function activeGroups() {

    await connectDB();

    const docs = await Skill.collection
        .find({ active: true })
        .toArray();

    const groups =
        new Map<string, Set<string>>();

    for (const d of docs) {

        if (
            typeof d.name !== 'string' ||
            !d.name.trim()
        ) {
            continue;
        }

        const label = groupName(d.name);

        const terms =
            groups.get(label) ||
            new Set<string>();

        for (const t of [

            d.normalizedName || d.name,

            ...(
                Array.isArray(d.aliases)
                    ? d.aliases
                    : []
            )

        ]) {

            if (
                typeof t === 'string' &&
                t.trim()
            ) {

                terms.add(norm(t));
            }
        }

        if (terms.size) {

            groups.set(label, terms);
        }
    }

    return groups;
}

// ==========================================
// SCAN TASK
// ==========================================

type Task = {

    label: string;
    term: string;
    offset: string;
    seen: string[];
    pages: number;
    done: boolean;
    invalid: number;

    lastError?: string;
    failedAttempts?: number;
    reportedTotal?: number;
    countDiscrepancy?: number;
    completedAt?: Date;
};

// ==========================================
// UTILITIES
// ==========================================

const safeKey = (value: string) =>
    value
        .replace(/\./g, '\uff0e')
        .replace(/\$/g, '\uff04');

const money = (
    raw: unknown,
    currency: string
) => {

    const text = String(raw || '');

    const values = text
        .replace(/,/g, '')
        .match(/\d+(?:\.\d+)?/g)
        ?.map(Number) || [];

    const value = values.length
        ? (values[0] + values[values.length - 1]) / 2
        : null;

    return value !== null && currency
        ? {
            rawValue: value,
            displayValue: text,
            currency
        }
        : undefined;
};

function errorMessage(error: unknown) {

    return error instanceof Error
        ? error.message
        : String(error);
}

class ScanBudgetError extends Error {}

class PageError extends Error {

    constructor(
        message: string,
        public status: number = 0,
        public nearEndEmpty: boolean = false
    ) {
        super(message);
    }
}

// ==========================================
// FETCH FREELANCER PAGE WITH RETRIES
// ==========================================

async function fetchPageWithRetry(
    req: NextRequest,
    task: Task,
    deadline: number
) {

    let lastError = 'Unable to retrieve Freelancer page';
    let consecutiveEmptyPages = 0;

    for (
        let attempt = 1;
        attempt <= MAX_ATTEMPTS;
        attempt++
    ) {

        // Preserve enough time to save the checkpoint.

        if (
            Date.now() +
            REQUEST_TIMEOUT_MS +
            5000 >= deadline
        ) {

            throw new ScanBudgetError(
                'Sync time budget exceeded.'
            );
        }

        try {

            const params = new URLSearchParams({

                q: task.term,
                skills: task.term,
                first: String(PAGE_SIZE),
                after: task.offset
            });

            console.log(
                '[Freelancer Watchlist] Fetching',
                {
                    technology: task.label,
                    term: task.term,
                    offset: task.offset,
                    page: task.pages + 1,
                    attempt
                }
            );

            const res = await getJobs(
                new NextRequest(
                    new URL(
                        '/api/freelancer/jobs?' +
                        params.toString(),
                        req.url
                    ),
                    {
                        signal: AbortSignal.timeout(
                            REQUEST_TIMEOUT_MS
                        )
                    }
                )
            );

            const data = await res.json();

            if (
                !res.ok ||
                data.success !== true
            ) {

                throw new PageError(
                    data.error ||
                    `Freelancer API returned ${res.status}`,
                    res.status
                );
            }

            if (
                !Array.isArray(data.jobs) ||
                !Array.isArray(data.rawIds) ||
                typeof data.pageInfo?.hasNextPage !== 'boolean'
            ) {

                throw new PageError(
                    'Invalid Freelancer page response.'
                );
            }

            if (
                typeof data.total === 'number' &&
                Number.isFinite(data.total) &&
                data.total >= 0
            ) {

                task.reportedTotal = data.total;
            }

            // Only tolerate a one-project discrepancy at the end of
            // a previously successful scan, after three empty responses.
            // hasNextPage may itself be derived from the reported total.
            if (data.rawIds.length === 0) {
                const offset = Number(task.offset);
                const total = typeof data.total === 'number' &&
                    Number.isSafeInteger(data.total) && data.total >= 0
                    ? data.total : null;
                const remaining = total === null ? null : total - offset;
                const unexpected = data.pageInfo.hasNextPage ||
                    (remaining !== null && remaining > 0);

                if (unexpected) {
                    const nearEnd = Number.isSafeInteger(offset) &&
                        offset > 0 && task.pages > 0 &&
                        remaining !== null && remaining > 0 &&
                        remaining <= TOTAL_COUNT_TOLERANCE;

                    if (nearEnd && ++consecutiveEmptyPages >= MAX_ATTEMPTS) {
                        console.warn('[Freelancer Watchlist] Final count discrepancy', {
                            technology: task.label, term: task.term,
                            offset, reportedTotal: total, missingProjects: remaining
                        });
                        return {
                            ...data,
                            countDiscrepancy: remaining,
                            pageInfo: { ...data.pageInfo, hasNextPage: false, endCursor: null }
                        };
                    }
                    if (!nearEnd) consecutiveEmptyPages = 0;
                    throw new PageError(
                        `Unexpected empty page for ${task.term}. ` +
                        `Offset: ${task.offset}, reported total: ${data.total}.`,
                        0, nearEnd
                    );
                }
            }

            return data;

        } catch (error) {

            if (!(error instanceof PageError && error.nearEndEmpty)) {
                consecutiveEmptyPages = 0;
            }
            lastError = errorMessage(error);

            console.warn(
                '[Freelancer Watchlist] Page attempt failed',
                {
                    technology: task.label,
                    term: task.term,
                    offset: task.offset,
                    attempt,
                    error: lastError
                }
            );

            const status = error instanceof PageError
                ? error.status
                : 0;

            // Do not repeatedly retry authentication
            // or rate-limit errors.

            if (
                [401, 403, 429].includes(status) ||
                /FREELANCER_ACCESS_TOKEN|unauthorized|invalid token|expired token|rate.limit|too many requests|\b429\b/i
                    .test(lastError)
            ) {

                throw error;
            }

            if (attempt >= MAX_ATTEMPTS) {

                throw error;
            }

            const delay = RETRY_DELAY_MS * attempt;

            if (
                Date.now() +
                delay +
                REQUEST_TIMEOUT_MS +
                5000 >= deadline
            ) {

                throw new ScanBudgetError(
                    'Sync time budget exceeded.'
                );
            }

            await sleep(delay);
        }
    }

    throw new Error(lastError);
}

// ==========================================
// MAIN SCAN FUNCTION
// ==========================================

export async function scan(
    req: NextRequest,
    selected: string[]
) {

    const { jobs, state } =
        await collections();

    const groups =
        await activeGroups();

    const labels = [
        ...new Set(
            selected.map(s => groupName(s))
        )
    ].sort();

    if (
        !labels.length ||
        labels.some(s => !groups.has(s))
    ) {

        throw new Error(
            'Select valid active technology groups.'
        );
    }

    // ==========================================
    // INITIALIZE TASKS
    // ==========================================

    const initial: Task[] = labels.flatMap(
        label =>
            [...groups.get(label)!]
                .sort()
                .map(term => ({

                    label,
                    term,

                    offset: '0',
                    seen: [],
                    pages: 0,
                    done: false,
                    invalid: 0,
                    failedAttempts: 0

                }))
    );

    const key = 'selection:' +
        createHash('sha256')
            .update(
                JSON.stringify(
                    initial.map(t => [
                        t.label,
                        t.term
                    ])
                )
            )
            .digest('hex');

    const owner = randomUUID();

    // ==========================================
    // ACQUIRE PLATFORM-WIDE LOCK
    // ==========================================

    try {

        await state.updateOne(
            { key: 'lock' },
            {
                $setOnInsert: {
                    key: 'lock',
                    lockedUntil: new Date(0)
                }
            },
            { upsert: true }
        );

    } catch (error) {

        if (
            (error as { code?: number }).code !== 11000
        ) {
            throw error;
        }
    }

    const lock = await state.updateOne(

        {
            key: 'lock',

            lockedUntil: {
                $lte: new Date()
            }
        },

        {
            $set: {

                owner,

                lockedUntil: new Date(
                    Date.now() + LOCK_DURATION_MS
                )
            }
        }
    );

    if (!lock.modifiedCount) {

        return {

            success: false,
            completed: false,
            resumable: false,
            busy: true,

            message:
                'Another Freelancer scan is running.',

            retryAfterSeconds: 15
        };
    }

    // ==========================================
    // RESTORE SAVED CHECKPOINT
    // ==========================================

    try {

        const old = await state.findOne({
            key
        });

        const resume =

            Array.isArray(old?.tasks) &&

            old.tasks.some(
                (t: Task) => !t.done
            ) &&

            Date.now() -
                new Date(old.startedAt).getTime()
                < 24 * 3600000;

        const tasks: Task[] = resume
            ? old!.tasks
            : initial;

        const startedAt = resume
            ? new Date(old!.startedAt)
            : new Date();

        let position = resume
            ? Number(old!.position) || 0
            : 0;

        const cutoff =
            startedAt.getTime() -
            LOOKBACK_DAYS * 86400000;

        const deadline =
            Date.now() + MAX_SYNC_TIME_MS;

        // Failed tasks are deferred until the
        // next invocation. Other tasks continue.

        const failedThisRun =
            new Set<Task>();

        const errors: string[] = [];

        let timeBudgetReached = false;
        let fatalError = false;
        let rateLimited = false;

        let insertedJobs = 0;
        let updatedJobs = 0;

        const uniqueJobs =
            new Set<string>();

        // ==========================================
        // SAVE CHECKPOINT
        // ==========================================

        const persist = async () => {

            const lease = await state.findOne({

                key: 'lock',
                owner,

                lockedUntil: {
                    $gt: new Date()
                }
            });

            if (!lease) {

                throw new Error(
                    'Freelancer scheduler lock lost.'
                );
            }

            await state.updateOne(

                { key },

                {
                    $set: {

                        key,
                        tasks,
                        position,
                        startedAt,

                        completedGroups:
                            labels.filter(label =>
                                tasks
                                    .filter(t => t.label === label)
                                    .every(t => t.done && !t.invalid)
                            ).length,

                        totalGroups: labels.length,

                        errors,

                        updatedAt: new Date()
                    }
                },

                { upsert: true }
            );
        };

        await persist();

        console.log(
            '[Freelancer Watchlist] Scan started',
            {
                resume,
                technologies: labels,
                totalGroups: labels.length,
                tasks: tasks.length
            }
        );

        // ==========================================
        // ROUND-ROBIN TECHNOLOGY SCANNING
        // ==========================================

        while (
            tasks.some(
                t => !t.done &&
                    !failedThisRun.has(t)
            )
        ) {

            if (
                Date.now() +
                REQUEST_TIMEOUT_MS +
                5000 >= deadline
            ) {

                timeBudgetReached = true;

                break;
            }

            const t =
                tasks[position % tasks.length];

            if (
                t.done ||
                failedThisRun.has(t)
            ) {

                position =
                    (position + 1) % tasks.length;

                continue;
            }

            // ==========================================
            // PROCESS INDIVIDUAL TECHNOLOGY PAGE
            // ==========================================

            try {

                if (t.pages >= MAX_PAGES) {

                    throw new Error(
                        `Page cap reached for ${t.term}; ` +
                        'coverage incomplete.'
                    );
                }

                const data =
                    await fetchPageWithRetry(
                        req,
                        t,
                        deadline
                    );

                // ==========================================
                // VALIDATE PAGINATION
                // ==========================================

                const signature =
                    createHash('sha256')
                        .update(
                            JSON.stringify(
                                [...data.rawIds]
                                    .map(String)
                                    .sort()
                            )
                        )
                        .digest('hex');

                if (
                    data.rawIds.length &&
                    t.seen.includes(signature)
                ) {

                    throw new Error(
                        `Repeated page for ${t.term}; ` +
                        'coverage incomplete.'
                    );
                }

                const next =
                    data.pageInfo.endCursor;

                const hasNextPage =
                    data.pageInfo.hasNextPage === true;

                if (
                    hasNextPage &&
                    (
                        next == null ||
                        !Number.isFinite(Number(next)) ||
                        Number(next) <= Number(t.offset) ||
                        !data.rawIds.length
                    )
                ) {

                    throw new Error(
                        `Invalid Freelancer pagination ` +
                        `for ${t.term}.`
                    );
                }

                // ==========================================
                // PREPARE DATABASE OPERATIONS
                // ==========================================

                const ops =
                    new Map<string, any>();

                let invalidOnPage = 0;

                for (const j of data.jobs) {

                    const id =
                        String(j.id || '');

                    const date = Date.parse(
                        j.createdDateTime ||
                        j.publishedDateTime ||
                        ''
                    );

                    if (
                        !/^\d+$/.test(id) ||
                        !Number.isFinite(date)
                    ) {

                        invalidOnPage++;

                        continue;
                    }

                    // Keep the original 60-day window.

                    if (
                        date < cutoff ||
                        date > Date.now()
                    ) {

                        continue;
                    }

                    const currency =
                        String(j.currency || '')
                            .toUpperCase();

                    const job = {

                        ...j,

                        freelancerProjectId: id,

                        publishedDateTime:
                            new Date(date).toISOString(),

                        amount: money(
                            j.amount?.displayValue,
                            currency
                        ),

                        hourlyBudgetMin: money(
                            j.hourlyBudgetMin?.displayValue,
                            currency
                        ),

                        hourlyBudgetMax: money(
                            j.hourlyBudgetMax?.displayValue,
                            currency
                        )
                    };

                    ops.set(id, {

                        updateOne: {

                            filter: {
                                projectId: id
                            },

                            update: {

                                $set: {

                                    job,

                                    publishedDateTime:
                                        new Date(date),

                                    lastSyncedAt:
                                        new Date()
                                },

                                $setOnInsert: {

                                    firstSeen:
                                        new Date()
                                },

                                $addToSet: {

                                    stacks: t.label
                                }
                            },

                            upsert: true
                        }
                    });
                }

                // ==========================================
                // SAVE PROJECTS
                // ==========================================

                if (ops.size) {

                    const result =
                        await jobs.bulkWrite(

                            [...ops.values()],

                            { ordered: false }
                        );

                    insertedJobs +=
                        result.upsertedCount || 0;

                    updatedJobs +=
                        result.modifiedCount || 0;

                    for (const id of ops.keys()) {

                        uniqueJobs.add(id);
                    }
                }

                // ==========================================
                // UPDATE SUCCESSFUL TASK CHECKPOINT
                // ==========================================

                t.pages++;

                t.invalid += invalidOnPage;

                if (data.rawIds.length) {

                    t.seen.push(signature);
                }

                t.lastError = undefined;
                t.failedAttempts = 0;

                t.countDiscrepancy = Number(data.countDiscrepancy) || 0;
                t.done = !hasNextPage;
                if (t.done) t.completedAt = new Date();

                if (!t.done) {

                    t.offset = String(next);
                }

                position =
                    (position + 1) % tasks.length;

                await persist();

                console.log(
                    '[Freelancer Watchlist] Page saved',
                    {

                        technology: t.label,
                        term: t.term,
                        page: t.pages,

                        rawProjects:
                            data.rawIds.length,

                        matchingProjects:
                            data.jobs.length,

                        savedProjects:
                            ops.size,

                        nextOffset:
                            t.offset,

                        completed:
                            t.done
                    }
                );

            } catch (error) {

                // Expected time-budget interruption.

                if (error instanceof ScanBudgetError) {

                    timeBudgetReached = true;

                    break;
                }

                const message =
                    errorMessage(error);

                t.lastError = message;

                t.failedAttempts =
                    (t.failedAttempts || 0) + 1;

                errors.push(
                    `${t.label} / ${t.term}: ${message}`
                );

                failedThisRun.add(t);

                console.error(
                    '[Freelancer Watchlist] Task failed',
                    {
                        technology: t.label,
                        term: t.term,
                        offset: t.offset,
                        error: message
                    }
                );

                // Keep the existing offset.
                // Never silently skip an unverified page.

                position =
                    (position + 1) % tasks.length;

                await persist();

                const status =
                    error instanceof PageError
                        ? error.status
                        : 0;

                rateLimited =
                    status === 429 ||
                    /\b429\b|rate.limit|too many requests/i
                        .test(message);

                fatalError =

                    [401, 403].includes(status) ||

                    /FREELANCER_ACCESS_TOKEN|unauthorized|invalid token|expired token|scheduler lock lost/i
                        .test(message);

                if (fatalError || rateLimited) {

                    break;
                }

                // Other technology tasks continue.
            }

            if (
                tasks.some(
                    x => !x.done &&
                        !failedThisRun.has(x)
                )
            ) {

                await sleep(REQUEST_DELAY_MS);
            }
        }

        // ==========================================
        // CALCULATE FINAL GROUP STATUS
        // ==========================================

        const completedLabels = labels.filter(

            label => tasks
                .filter(t => t.label === label)
                .every(t => t.done && !t.invalid)
        );

        const completedGroups =
            completedLabels.length;

        const totalGroups =
            labels.length;

        const pendingGroups =
            totalGroups - completedGroups;

        const exhausted =
            tasks.every(t => t.done);

        const invalid = tasks.reduce(
            (total, t) =>
                total + t.invalid,
            0
        );

        const completed =

            exhausted &&

            completedGroups === totalGroups &&

            invalid === 0;

        // ==========================================
        // UPDATE COMPLETED TECHNOLOGY TIMESTAMPS
        // ==========================================

        // Reconcile completed groups, including groups
        // completed before an interrupted invocation.

        const timestampFields:
            Record<string, Date> = {};

        for (const label of completedLabels) {

            timestampFields[
                'lastRun.' + safeKey(label)
            ] = new Date(Math.max(...tasks.filter(t => t.label === label).map(t => new Date(t.completedAt || startedAt).getTime())));
        }

        const warnings = tasks.filter(t => (t.countDiscrepancy || 0) > 0).map(t =>
            `${t.label} / ${t.term}: pagination ended with ${t.countDiscrepancy} project(s) unaccounted for in the reported total.`
        );
        const coverageFields: Record<string, unknown> = {};
        for (const label of completedLabels) {
            const groupTasks = tasks.filter(t => t.label === label);
            coverageFields['lastScanCoverage.' + safeKey(label)] = {
                status: groupTasks.some(t => t.countDiscrepancy) ? 'completed_with_warning' : 'pagination_completed',
                warnings: warnings.filter(w => w.startsWith(label + ' / ')),
                checkedAt: timestampFields['lastRun.' + safeKey(label)]
            };
        }

        if (
            Object.keys(timestampFields).length
        ) {

            await state.updateOne(

                { key: 'timestamps' },

                {
                    $max: timestampFields,
                    $set: coverageFields
                },

                { upsert: true }
            );
        }

        // ==========================================
        // RESUME DECISION
        // ==========================================

        const remainingRunnableTasks = tasks.some(

            t => !t.done &&
                !failedThisRun.has(t)
        );

        const resumable =

            !completed &&

            !fatalError &&

            !rateLimited &&

            timeBudgetReached &&

            remainingRunnableTasks;

        const progress = totalGroups
            ? Number(
                (
                    completedGroups /
                    totalGroups * 100
                ).toFixed(2)
            )
            : 0;

        if (invalid > 0) {

            errors.push(
                `${invalid} invalid project records; ` +
                'coverage incomplete.'
            );
        }

        if (timeBudgetReached) {

            errors.push(
                'Sync time budget exceeded; progress saved.'
            );
        }

        // Only remove a fully successful checkpoint.

        if (completed) {

            await state.deleteOne({
                key
            });

        } else {

            await persist();
        }

        // ==========================================
        // RESPONSE MESSAGE
        // ==========================================

        let message: string;

        if (completed) {

            message =
                `Selected Freelancer scan completed. ` +
                `${completedGroups}/${totalGroups} groups scanned.` +
                (warnings.length ? ` Warning: ${warnings.join(" | ")}` : "");

        } else if (rateLimited) {

            message =
                'Freelancer API rate limit reached. ' +
                'Progress saved. Retry later.';

        } else if (fatalError) {

            message =
                errors[0] ||
                'Freelancer authorization failed.';

        } else if (resumable) {

            message =
                `Scanned ${completedGroups} of ${totalGroups} ` +
                'technology groups. Progress saved. ' +
                'Ready to continue.';

        } else {

            message =
                `Scanned ${completedGroups} of ${totalGroups} ` +
                'technology groups. ' +
                'Some pages remain incomplete. ' +
                'Saved projects retained.';

        }

        const result = {

            success: completed,
            completed,
            resumable,

            busy: false,
            rateLimited,

            completedGroups,
            totalGroups,
            pendingGroups,
            progress,

            jobs: uniqueJobs.size,
            insertedJobs,
            updatedJobs,

            lookbackDays: LOOKBACK_DAYS,

            retryAfterSeconds:
                rateLimited ? 300 : 3,

            failedTechnologies: [

                ...new Set(
                    tasks
                        .filter(t => t.lastError)
                        .map(t => t.label)
                )
            ],

            errors,
            warnings,
            completedWithWarnings: completed && warnings.length > 0,
            message
        };

        console.log(
            '[Freelancer Watchlist] Scan result',
            result
        );

        return result;

    } finally {

        // ==========================================
        // RELEASE PLATFORM LOCK
        // ==========================================

        await state.updateOne(

            {
                key: 'lock',
                owner
            },

            {
                $set: {
                    lockedUntil: new Date(0)
                }
            }
        );
    }
}
