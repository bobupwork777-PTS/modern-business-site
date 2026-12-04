
import mongoose from "mongoose";
import { randomUUID, createHash } from "node:crypto";
import { connectDB } from "@/lib/mongodb";
import Skill from "@/lib/models/Skill";
import WatchlistJob from "@/lib/models/WatchlistJob";
import { fetchUpworkPage } from "./watchlistUpwork";

// ==========================================
// SCHEDULER CONFIGURATION
// ==========================================

const LOOKBACK_DAYS = 15;
const PAGE_SIZE = 50;
const MAX_PAGES = 200;
const REQUEST_DELAY_MS = 3000;

// Leave 60 seconds of headroom for the 300-second route
const MAX_SYNC_TIME_MS = 240_000;

// Crash recovery lease: 330 seconds
const LOCK_DURATION_MS = 330_000;

// ==========================================
// SKILL GROUPS
// ==========================================

const GROUPS: Record<string, string[]> = {
    "Wix Studio": [
        "wix",
        "velo",
        "wix studio",
        "wix velo"
    ],

    Webflow: [
        "relume",
        "finsweet",
        "webflow"
    ],

    GoHighLevel: [
        "ghl",
        "go high level",
        "gohighlevel"
    ]
};

// ==========================================
// UTILITY FUNCTIONS
// ==========================================

const normalize = (value: string) =>
    value.trim().toLowerCase();

const group = (value: string) =>
    Object.keys(GROUPS).find(key =>
        GROUPS[key].includes(normalize(value))
    ) || value;

const sleep = (ms: number) =>
    new Promise(resolve => setTimeout(resolve, ms));

function safeKey(value: string) {
    return value
        .replace(/\./g, "\uFF0E")
        .replace(/\$/g, "\uFF04");
}

function getJobId(job: any): string {
    const ciphertext = String(
        job.ciphertext || ""
    ).trim();

    if (ciphertext) {
        return ciphertext;
    }

    const url = String(job.url || "");

    const matched = url.match(/~[a-zA-Z0-9]+/);

    if (matched) {
        return matched[0];
    }

    return String(job.id || "").trim();
}

function getJobUrl(job: any): string | undefined {

    if (typeof job.url === "string" && job.url.trim()) {
        try {
            const url = new URL(
                job.url,
                "https://www.upwork.com"
            );

            if (
                url.protocol === "https:" &&
                ["upwork.com", "www.upwork.com"]
                    .includes(url.hostname) &&
                /^\/(?:jobs\/|freelance-jobs\/apply\/)/
                    .test(url.pathname)
            ) {
                return url.href;
            }

        } catch {
            // Try ciphertext below.
        }
    }

    const id = getJobId(job);

    if (/^~[a-zA-Z0-9]+$/.test(id)) {
        return `https://www.upwork.com/jobs/${id}`;
    }

    return undefined;
}

// ==========================================
// MAIN SYNCHRONIZATION FUNCTION
// ==========================================

export async function syncWatchlist(origin: string, selectedTechnologies?: readonly string[]) {
    const manual = selectedTechnologies !== undefined;
    const requested = [...new Set((selectedTechnologies ?? []).map(name => normalize(group(name.trim()))))].sort();
    if (manual && !requested.length) throw new Error("Select at least one technology");
    const scopeHash = createHash("sha256").update(JSON.stringify(requested)).digest("hex");
    const checkpointKey = manual ? `manualCheckpoints.${scopeHash}` : "roundRobin";
    const statsPrefix = manual ? "lastManualScan." : "";

    const deadline = Date.now() + MAX_SYNC_TIME_MS;
    await connectDB();

    await WatchlistJob.createIndexes();

    const state = mongoose.connection.db!
        .collection("watchlist_sync_state");

    const owner = randomUUID();
    const started = new Date();



    // ==========================================
    // INITIALIZE SCHEDULER STATE
    // ==========================================

    try {
        await state.createIndex(
            { key: 1 },
            { unique: true }
        );

        await state.updateOne(
            { key: "daily" },
            {
                $setOnInsert: {
                    key: "daily",
                    lockedUntil: new Date(0)
                }
            },
            { upsert: true }
        );

    } catch (error) {

        if ((error as { code?: number }).code !== 11000) {
            throw error;
        }
    }

    // ==========================================
    // PREVENT OVERLAPPING SCHEDULER EXECUTIONS
    // ==========================================

    const lock = await state.updateOne(
        {
            key: "daily",
            lockedUntil: {
                $lte: new Date()
            }
        },
        {
            $set: {
                owner,
                lockedUntil: new Date(
                    Date.now() + LOCK_DURATION_MS
                ),
                [`${statsPrefix}startedAt`]: started,
                [`${statsPrefix}status`]: "running",
                [`${statsPrefix}lookbackDays`]: LOOKBACK_DAYS,
                [`${statsPrefix}errors`]: []
            }
        }
    );

    if (!lock.modifiedCount) {
        return {
            success: false,
            busy: true,
            errors: [
                "Another sync is running."
            ]
        };
    }

    const errors: string[] = [];

    const unique = new Set<string>();

    let completed = 0;
    let totalGroups = 0;
    let insertedJobs = 0;
    let updatedJobs = 0;

    try {

        // ==========================================
        // FETCH ACTIVE SKILLS FROM MONGODB
        // ==========================================

        const docs = await Skill.collection
            .find({ active: true })
            .sort({ name: 1 })
            .toArray();

        const groups = new Map<string, Set<string>>();

        for (const doc of docs) {

            if (
                typeof doc.name !== "string" ||
                !doc.name.trim()
            ) {
                continue;
            }

            const key = group(doc.name);
            if (manual && !requested.includes(normalize(key))) continue;

            const terms =
                groups.get(key) || new Set<string>();

            const aliases = Array.isArray(doc.aliases)
                ? doc.aliases
                : [];

            for (const term of [
                doc.normalizedName || doc.name,
                ...aliases
            ]) {

                if (
                    typeof term === "string" &&
                    term.trim()
                ) {
                    terms.add(normalize(term));
                }
            }

            if (terms.size) {
                groups.set(key, terms);
            }
        }

        if (manual && requested.some(name => !Array.from(groups.keys()).some(key => normalize(key) === name))) {
            throw new Error("One or more selected technologies are no longer active");
        }
        totalGroups = groups.size;
        if (!totalGroups) throw new Error("No active technology groups found");

        // ==========================================
        // LAST 30 DAYS DATE RANGE
        // ==========================================

        let cutoff =
            started.getTime() -
            LOOKBACK_DAYS * 24 * 60 * 60 * 1000;

        console.log(
            "[Watchlist] Sync started",
            {
                lookbackDays: LOOKBACK_DAYS,
                totalGroups,
                from: new Date(cutoff).toISOString(),
                to: started.toISOString()
            }
        );

        // ==========================================
        // PROCESS TECHNOLOGY GROUPS
        // ==========================================

        // One page per active search term in each round. Persist position
        // after each saved page so later invocations resume unfinished work.
        type Task = { label: string; term: string; after: string; loaded: number; page: number; ended: boolean; skippedInvalid?: number; cursors: string[]; signatures: string[] };
        const initial: Task[] = Array.from(groups, ([label, terms]) =>
            Array.from(terms, term => ({ label, term, after: "0", loaded: 0, page: 0, ended: false, cursors: [], signatures: [] }))).flat();
        const fingerprint = "upstream-cursor-v2:" + JSON.stringify(initial.map(t => [t.label, t.term]));
        const previous = await state.findOne({ key: "daily", owner });
        const checkpoint = manual ? previous?.manualCheckpoints?.[scopeHash] : previous?.roundRobin;
        const resume = checkpoint?.fingerprint === fingerprint && Array.isArray(checkpoint.tasks) &&
            checkpoint.tasks.length === initial.length && checkpoint.tasks.some((t: Task) => !t.ended) &&
            Date.now() - new Date(checkpoint.startedAt).getTime() < 72 * 3600_000;
        const tasks: Task[] = resume ? checkpoint.tasks : initial;
        let position: number = resume ? Number(checkpoint.position) || 0 : 0;
        const cycleStarted = resume ? new Date(checkpoint.startedAt) : started;
        cutoff = cycleStarted.getTime() - LOOKBACK_DAYS * 86400000;
        // A moving upstream search can shift offsets between runs; upserts
        // prevent duplicates but do not guarantee a stable snapshot.
        const persist = async (finishedLabel?: string) => {
            const done = Array.from(groups.keys()).filter(label => tasks.filter(t => t.label === label).every(t => t.ended));
            completed = done.length;
            const result = await state.updateOne({ key: "daily", owner }, { $set: {
                [checkpointKey]: { fingerprint, tasks, position, startedAt: cycleStarted },
                [`${statsPrefix}completedGroups`]: completed, [`${statsPrefix}totalGroups`]: totalGroups, [`${statsPrefix}jobs`]: unique.size, [`${statsPrefix}insertedJobs`]: insertedJobs, [`${statsPrefix}updatedJobs`]: updatedJobs,
                 ...(finishedLabel ? { [`lastRun.${safeKey(finishedLabel)}`]: new Date() } : {})
            }});
            if (!result.matchedCount) throw new Error("Scheduler lock lost");
        };
        await persist();
        if (previous?.cooldownUntil && new Date(previous.cooldownUntil).getTime() > Date.now()) {
            throw new Error("Upwork cooldown still active; retry after " + new Date(previous.cooldownUntil).toISOString());
        }
        const failedThisRun = new Set<Task>();
        while (tasks.some(t => !t.ended && !failedThisRun.has(t))) {
            if (Date.now() + REQUEST_DELAY_MS + 30_000 >= deadline) { errors.push("Sync time budget exceeded; progress saved."); break; }
            const task = tasks[position % tasks.length];
            if (task.ended || failedThisRun.has(task)) { position = (position + 1) % tasks.length; continue; }
            const { label, term, page } = task;
            let { after, loaded } = task;
            // Explicit boolean prevents control-flow narrowing to literal false.
            let ended: boolean = task.ended;
            const cursors = new Set(task.cursors);
            const signatures = new Set(task.signatures);
            try {
                if (page >= MAX_PAGES) throw new Error("Page limit reached");
                if (
                    Date.now() + REQUEST_DELAY_MS + 30_000
                    >= deadline
                ) {
                    throw new Error(
                        "Sync time budget exceeded"
                    );
                }

                if (cursors.has(after)) {
                    throw new Error(
                        "Repeated pagination cursor"
                    );
                }

                cursors.add(after);

                await sleep(REQUEST_DELAY_MS);

                console.log(
                    `[Watchlist] ${label} | ${term} | Page ${page + 1}`
                );

                // ==================================
                // FETCH LAST 30 DAYS UPWORK JOBS
                // ==================================

                const raw = await fetchUpworkPage(
                    origin,
                    new URLSearchParams({
                        first: String(PAGE_SIZE),
                        q: "",
                        skills: term,
                        after,
                        countries: "",
                        paymentVerified: "all",
                        applicants: "all",
                        previousClient: "false",
                        postedDays: String(LOOKBACK_DAYS),
                        watchlistMode: "true"
                    })
                );

                if (
                    !raw ||
                    raw.success === false
                ) {
                    throw new Error(
                        raw?.error ||
                        "Upwork API request failed"
                    );
                }

                // ==================================
                // EXTRACT JOBS FROM API RESPONSE
                // ==================================

                const candidates = [
                    raw,
                    raw.jobs,
                    raw.results,
                    raw.items,
                    raw.nodes,
                    raw.edges,
                    raw.data,
                    raw.data?.jobs,
                    raw.data?.results,
                    raw.data?.items,
                    raw.data?.edges,
                    raw.jobs?.edges,
                    raw.jobs?.nodes,
                    raw.data?.jobs?.edges,
                    raw.data?.jobs?.nodes,
                    raw.data?.nodes
                ];

                const arr =
                    candidates.find(Array.isArray);

                if (!arr) {
                    throw new Error(
                        "Unknown Upwork response shape"
                    );
                }

                const jobs = arr
                    .map((item: any) =>
                        item?.node || item
                    )
                    .filter(Boolean);

                // ==================================
                // PREVENT REPEATED PAGES
                // ==================================

                const signature = createHash("sha256").update(JSON.stringify(
                    jobs.map(
                        (job: any) =>
                            getJobId(job) ||
                            job.title ||
                            ""
                    ).sort()
                )).digest("hex");

                if (
                    jobs.length &&
                    signatures.has(signature)
                ) {
                    throw new Error(
                        "Repeated Upwork page"
                    );
                }

                signatures.add(signature);

                // ==================================
                // PREPARE DATABASE OPERATIONS
                // ==================================

                const ops =
                    new Map<string, any>();

                for (const job of jobs) {

                    const id = getJobId(job);

                    const publishedDate = new Date(
                        job.publishedDateTime ||
                        job.createdDateTime ||
                        ""
                    );

                    const publishedTime =
                        publishedDate.getTime();

                    if (
                        !id ||
                        !Number.isFinite(publishedTime) ||
                        publishedTime < cutoff ||
                        publishedTime > cycleStarted.getTime()
                    ) {
                        continue;
                    }

                    const fields:
                        Record<string, unknown> = {

                        publishedDateTime:
                            publishedDate,

                        lastSyncedAt: new Date()
                    };

                    const allowedFields = [
                        "ciphertext",
                        "title",
                        "description",
                        "jobType",
                        "amount",
                        "hourlyBudgetMin",
                        "hourlyBudgetMax",
                        "totalApplicants",
                        "client"
                    ];

                    for (
                        const field of allowedFields
                    ) {

                        if (job[field] != null) {
                            fields[field] =
                                job[field];
                        }
                    }

                    const url = getJobUrl(job);

                    if (url) {
                        fields.url = url;
                    }

                    const insertFields:
                        Record<string, unknown> = {

                        firstSeenAt: started
                    };

                    // Do not overwrite an existing
                    // title when the API omits it.

                    if (
                        typeof fields.title !== "string" ||
                        !fields.title.trim()
                    ) {
                        delete fields.title;

                        insertFields.title =
                            "Untitled job";
                    }

                    // ==================================
                    // INSERT OR UPDATE EXISTING JOB
                    // ==================================

                    ops.set(id, {
                        updateOne: {

                            filter: {
                                upworkJobId: id
                            },

                            update: {

                                $set: fields,

                                $setOnInsert:
                                    insertFields,

                                $addToSet: {
                                    skills: term,
                                    skillGroups: label
                                }
                            },

                            upsert: true
                        }
                    });
                }

                // ==================================
                // SAVE JOBS IN MONGODB
                // ==================================

                if (ops.size) {

                    const result =
                        await WatchlistJob.bulkWrite(
                            [...ops.values()],
                            { ordered: false }
                        );

                    insertedJobs +=
                        result.upsertedCount || 0;

                    updatedJobs +=
                        result.modifiedCount || 0;

                    for (const id of ops.keys()) {
                        unique.add(id);
                    }
                }

                loaded += Number(raw.rawCount ?? jobs.length);
                const skippedInvalid = Number(raw.skippedInvalid || 0) + jobs.filter((job: any) => !getJobId(job) || !Number.isFinite(new Date(job.publishedDateTime || job.createdDateTime || "").getTime())).length;

                console.log(
                    "[Watchlist] Saved page",
                    {
                        technology: label,
                        skill: term,
                        page: page + 1,
                        received: jobs.length,
                        saved: ops.size,
                        uniqueJobs: unique.size
                    }
                );

                // ==================================
                // READ PAGINATION INFORMATION
                // ==================================

                const containers = [
                    raw,
                    raw.jobs,
                    raw.results,
                    raw.data,
                    raw.data?.jobs,
                    raw.data?.results,
                    raw.pagination,
                    raw.meta
                ].filter(Boolean);

                const info = containers
                    .map(item =>
                        item.pageInfo ||
                        item.pagination ||
                        (
                            "hasNextPage" in Object(item)
                                ? item
                                : undefined
                        )
                    )
                    .find(Boolean);

                const totalRaw = containers
                    .map(item =>
                        item.totalCount ??
                        item.totalResults ??
                        item.total
                    )
                    .find(value =>
                        value != null &&
                        value !== "" &&
                        Number.isFinite(Number(value)) &&
                        Number(value) >= 0
                    );

                const total =
                    totalRaw == null
                        ? undefined
                        : Number(totalRaw);

                const next =
                    info?.endCursor ??
                    info?.nextCursor ??
                    info?.nextOffset ??
                    raw.nextCursor ??
                    raw.nextOffset ??
                    raw.data?.nextCursor ??
                    raw.data?.nextOffset;

                // ==================================
                // PAGINATION COMPLETION
                // ==================================

                if (info?.hasNextPage === false ||
                    
                    (info?.hasNextPage !== true && total !== undefined && loaded >= total)) {
                    ended = true;
                } else if (!jobs.length) {
                    if (info?.hasNextPage === true || (total !== undefined && loaded < total)) {
                        throw new Error("Pagination ended early");
                    }
                    ended = true;
                } else if (next != null && String(next) !== "") {
                    after = String(next);
                } else if (info?.hasNextPage === true || (total !== undefined && loaded < total) || jobs.length >= PAGE_SIZE) {
                    after = String(loaded);
                } else {
                    ended = true;
                }

                Object.assign(task, { after, loaded, ended, skippedInvalid: (task.skippedInvalid || 0) + skippedInvalid, page: page + 1,
                    cursors: Array.from(cursors), signatures: Array.from(signatures) });
                position = (position + 1) % tasks.length;
                await persist(ended && tasks.filter(t => t.label === label).every(t => t.ended && !t.skippedInvalid) ? label : undefined);

            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                errors.push(`${label} / ${term}: ${message}`);
                failedThisRun.add(task);
                if (/repeated pagination cursor|repeated upwork page|pagination ended early/i.test(message)) {
                    Object.assign(task, { after: "0", loaded: 0, page: 0, cursors: [], signatures: [] });
                }
                // Preserve the failed cursor; rotate to the next skill.
                position = (position + 1) % tasks.length;
                await persist();
                if (/\b429\b|rate.limit|too many requests/i.test(message)) {
                    await state.updateOne({ key: "daily", owner }, { $set: {
                        cooldownUntil: new Date(Date.now() + Math.max(5 * 60_000, Number((error as { retryAfterMs?: number })?.retryAfterMs) || 0))
                    }});
                    break;
                }
                if (/time budget|unauthorized|authentication|\b401\b|\b403\b|scheduler lock lost/i.test(message)) break;
                if (/non null|non-null|bubble up null/i.test(message)) continue;
                if (/\b5\d\d\b/i.test(message)) break;
                // A skill-specific error does not block other skills.
            }
        }
        const skippedTotal = tasks.reduce((sum, t) => sum + (t.skippedInvalid || 0), 0);
        if (skippedTotal) errors.push(`${skippedTotal} invalid upstream records skipped during this cycle; coverage incomplete.`);
        if (tasks.every(t => t.ended)) {
            await state.updateOne({ key: "daily", owner }, { $unset: { [checkpointKey]: "", cooldownUntil: "" } });
        }

        // ==========================================
        // FINAL VALIDATION
        // ==========================================

        if (
            completed !== totalGroups &&
            !errors.length
        ) {
            errors.push(
                "Some groups were not scanned"
            );
        }

        const result = {
            success: errors.length === 0 && completed === totalGroups && totalGroups > 0,
            lookbackDays: LOOKBACK_DAYS,
            jobs: unique.size,
            insertedJobs,
            updatedJobs,
            completedGroups: completed,
            totalGroups,
            checkpointKey,
            errors
        };

        console.log(
            "[Watchlist] Sync completed",
            result
        );

        return result;

    } catch (error) {

        errors.push(
            error instanceof Error
                ? error.message
                : "Sync failed"
        );

        return {
            success: false,
            lookbackDays: LOOKBACK_DAYS,
            jobs: unique.size,
            insertedJobs,
            updatedJobs,
            completedGroups: completed,
            totalGroups,
            checkpointKey,
            errors
        };

    } finally {

        // ==========================================
        // RELEASE LOCK AND SAVE SCHEDULER STATUS
        // ==========================================

        await state.updateOne(
            {
                key: "daily",
                owner
            },
            {
                $set: {

                    lockedUntil: new Date(0),

                    [`${statsPrefix}finishedAt`]: new Date(),

                    [`${statsPrefix}status`]: errors.length
                        ? "partial"
                        : "success",

                    [`${statsPrefix}errors`]: errors,

                    [`${statsPrefix}jobs`]: unique.size,

                    [`${statsPrefix}insertedJobs`]: insertedJobs,

                    [`${statsPrefix}updatedJobs`]: updatedJobs,

                    [`${statsPrefix}completedGroups`]: completed,

                    [`${statsPrefix}totalGroups`]: totalGroups,

                    [`${statsPrefix}lookbackDays`]: LOOKBACK_DAYS
                },

                ...(
                    errors.length
                        ? {}
                        : {
                            $currentDate: {
                                [`${statsPrefix}lastSuccessfulAt`]: true
                            }
                        }
                )
            }
        );
    }
}
