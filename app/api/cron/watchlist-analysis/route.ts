import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

import { connectDB } from "@/lib/mongodb";
import WatchlistJob from "@/lib/models/WatchlistJob";

import {
    groupName,
    groupDays,
    dateKey
} from "@/lib/watchlist-analysis/shared";

import type {
    Entry
} from "@/lib/watchlist-analysis/shared";

import {
    runDailyReport
} from "@/lib/watchlist-analysis/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;


// ==========================================
// JSON RESPONSE
// ==========================================

function reply(body: unknown, status = 200) {

    return NextResponse.json(body, {
        status,
        headers: {
            "Cache-Control": "no-store"
        }
    });

}


// ==========================================
// CRON AUTHORIZATION
// ==========================================

function isAuthorized(
    authorization: string | null,
    secret: string
): boolean {

    if (!authorization || !secret) {
        return false;
    }

    const received = Buffer.from(authorization);

    const expected = Buffer.from(
        `Bearer ${secret}`
    );

    if (received.length !== expected.length) {
        return false;
    }

    return timingSafeEqual(received, expected);

}


// ==========================================
// ANALYSIS RESULT TYPE
// ==========================================

// Expose useful diagnostics without returning known credentials.
function safeError(error: unknown): string {
    let message = error instanceof Error ? error.message : "Unknown analysis error";
    for (const name of ["GEMINI_API_KEY", "MONGODB_URI", "CRON_SECRET", "VERCEL_OIDC_TOKEN", "WATCHLIST_SESSION_COOKIE"]) {
        const secret = process.env[name];
        if (secret && secret.length >= 8) message = message.split(secret).join("[REDACTED]");
    }
    return message
        .replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, "[REDACTED DATABASE URI]")
        .replace(/\bAIza[\w-]+/g, "[REDACTED API KEY]")
        .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [REDACTED]")
        .slice(0, 1000);
}

type AnalysisResult = {
    technology: string;
    date: string;
    totalJobs: number;
    success: boolean;
    error?: string;
};


// ==========================================
// MAIN CRON FUNCTION
// ==========================================

export async function GET(req: NextRequest) {

    const secret = process.env.CRON_SECRET || "";

    if (!secret) {

        return reply({
            success: false,
            error: "CRON_SECRET is not configured."
        }, 503);

    }

    if (!isAuthorized(
        req.headers.get("authorization"),
        secret
    )) {

        return reply({
            success: false,
            error: "Unauthorized"
        }, 401);

    }


    // ==========================================
    // REQUEST PARAMETERS
    // ==========================================

    const params = req.nextUrl.searchParams;

    const days = Number(
        params.get("days") || 2
    );

    const selectedTechnology =
        params.get("technology")?.trim() || "";

    const selectedDate =
        params.get("date")?.trim() || "";

    const limit = Number(
        params.get("limit") || 5
    );

    const offset = Number(
        params.get("offset") || 0
    );

    if (
        !Number.isInteger(days) ||
        days < 1 ||
        days > 90 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 20 ||
        !Number.isInteger(offset) ||
        offset < 0
    ) {

        return reply({
            success: false,
            error: "Invalid analysis parameters."
        }, 400);

    }

    if (
        selectedDate &&
        !/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)
    ) {

        return reply({
            success: false,
            error: "Invalid date format."
        }, 400);

    }


    const startedAt = new Date();

    const startTime = Date.now();

    const results: AnalysisResult[] = [];


    try {

        // ==========================================
        // VERIFY GEMINI CONFIGURATION
        // ==========================================

        if (
            !process.env.GEMINI_API_KEY?.trim() ||
            process.env.GEMINI_API_KEY.trim() === "[SENSITIVE]" ||
            !process.env.GEMINI_MODEL?.trim() ||
            process.env.GEMINI_MODEL.trim() === "[SENSITIVE]"
        ) {

            return reply({
                success: false,
                error: "Gemini environment variables are missing."
            }, 503);

        }


        // ==========================================
        // CONNECT MONGODB
        // ==========================================

        await connectDB();

        console.log(
            "[Gemini Analysis] Started",
            {
                days,
                technology: selectedTechnology || "All",
                date: selectedDate || "All"
            }
        );


        // ==========================================
        // DATE RANGE
        // ==========================================

        const now = new Date();

        const startDateKey = dateKey(
            new Date(
                now.getTime() -
                (days - 1) * 86400000
            )
        );

        const fromDate = new Date(
            `${startDateKey}T00:00:00+05:30`
        );


        // ==========================================
        // RETRIEVE EXISTING SAVED JOBS
        // ==========================================

        const documents = await WatchlistJob.find({

            publishedDateTime: {
                $gte: fromDate,
                $lte: now
            }

        })

            .select({
                _id: 0,
                upworkJobId: 1,
                ciphertext: 1,
                url: 1,
                title: 1,
                description: 1,
                publishedDateTime: 1,
                createdDateTime: 1,
                hourlyBudgetMin: 1,
                hourlyBudgetMax: 1,
                amount: 1,
                skillGroups: 1,
                firstSeenAt: 1
            })

            .sort({
                publishedDateTime: -1
            })

            .lean();


        // ==========================================
        // CONVERT TO EXISTING ENTRY STRUCTURE
        // ==========================================

        const entries: Entry[] = documents.map(
            document => {

                const job = document as unknown as
                    Entry["job"] & {
                        skillGroups?: string[];
                        firstSeenAt?: string;
                    };

                return {

                    job: {

                        id: job.upworkJobId,

                        upworkJobId: job.upworkJobId,

                        ciphertext: job.ciphertext,

                        url: job.url,

                        title: job.title || "",

                        description: job.description || "",

                        publishedDateTime:
                            job.publishedDateTime
                                ? new Date(
                                    job.publishedDateTime
                                ).toISOString()
                                : undefined,

                        createdDateTime:
                            job.createdDateTime
                                ? new Date(
                                    job.createdDateTime
                                ).toISOString()
                                : undefined,

                        hourlyBudgetMin:
                            job.hourlyBudgetMin,

                        hourlyBudgetMax:
                            job.hourlyBudgetMax,

                        amount: job.amount

                    },

                    stacks: Array.isArray(job.skillGroups)
                        ? job.skillGroups
                        : [],

                    firstSeen: job.firstSeenAt
                        ? new Date(
                            job.firstSeenAt
                        ).toISOString()
                        : undefined

                };

            }
        );


        // ==========================================
        // GET AVAILABLE TECHNOLOGIES
        // ==========================================

        const technologies = Array.from(

            new Set(

                entries.flatMap(entry =>

                    entry.stacks

                        .filter(stack =>
                            typeof stack === "string" &&
                            stack.trim()
                        )

                        .map(groupName)

                )

            )

        ).sort();


        const selectedTechnologies =
            selectedTechnology

                ? technologies.filter(
                    technology =>
                        groupName(technology) ===
                        groupName(selectedTechnology)
                )

                : technologies;


        // ==========================================
        // PREPARE DAILY ANALYSIS TASKS
        // ==========================================

        const tasks = selectedTechnologies.flatMap(
            technology => {

                return groupDays(
                    entries,
                    technology,
                    days
                )

                    .filter(day =>
                        !selectedDate ||
                        day.date === selectedDate
                    )

                    .map(day => ({

                        technology,

                        date: day.date,

                        jobs: day.jobs

                    }));

            }
        ).sort((a, b) =>

            b.date.localeCompare(a.date) ||

            a.technology.localeCompare(b.technology)

        );


        const selectedTasks = tasks.slice(
            offset,
            offset + limit
        );

        console.log(
            "[Gemini Analysis] Tasks prepared",
            {
                jobs: entries.length,
                technologies: selectedTechnologies.length,
                totalTasks: tasks.length,
                selectedTasks: selectedTasks.length
            }
        );


        // ==========================================
        // RUN GEMINI DAILY REPORTS
        // ==========================================

        for (const task of selectedTasks) {

            // Soft time limit before starting another task.
            // A single Gemini report can still take longer.

            if (Date.now() - startTime > 180000) {

                console.log(
                    "[Gemini Analysis] Time budget reached."
                );

                break;

            }

            try {

                console.log(
                    "[Gemini Analysis] Processing",
                    {
                        technology: task.technology,
                        date: task.date,
                        jobs: task.jobs.length
                    }
                );


                await runDailyReport(

                    task.technology,

                    task.date,

                    task.jobs

                );


                results.push({

                    technology: task.technology,

                    date: task.date,

                    totalJobs: task.jobs.length,

                    success: true

                });

                console.log(
                    "[Gemini Analysis] Report saved",
                    task.technology,
                    task.date
                );


            } catch (error) {
                const detail = safeError(error);
                console.error("[Gemini Analysis] Report failed", {
                    technology: task.technology,
                    date: task.date,
                    error: detail
                });
                results.push({
                    technology: task.technology,
                    date: task.date,
                    totalJobs: task.jobs.length,
                    success: false,
                    error: process.env.NODE_ENV === "development"
                        ? detail
                        : "Report generation failed. Check server logs."
                });
            }

        }


        // ==========================================
        // FINAL RESPONSE
        // ==========================================

        const completed = results.filter(
            result => result.success
        ).length;

        const failed = results.filter(
            result => !result.success
        ).length;

        const nextOffset = offset + results.length;

        const hasMore = nextOffset < tasks.length;


        return reply({

            success: failed === 0,

            status: failed
                ? "partial"
                : hasMore
                    ? "in-progress"
                    : "completed",

            technology:
                selectedTechnology || "All technologies",

            days,

            totalJobs: entries.length,

            totalTechnologies:
                selectedTechnologies.length,

            totalTasks: tasks.length,

            completed,

            failed,

            hasMore,

            nextOffset,

            results,

            startedAt: startedAt.toISOString(),

            finishedAt: new Date().toISOString(),

            durationSeconds: Number(

                (
                    (Date.now() - startTime) / 1000
                ).toFixed(2)

            )

        }, failed ? 503 : 200);


    } catch (error) {
        const detail = safeError(error);
        console.error("[Gemini Analysis] Cron failed", detail);
        return reply({
            success: false,
            error: process.env.NODE_ENV === "development"
                ? detail
                : "Watchlist analysis failed.",
            results
        }, 500);
    }
}
