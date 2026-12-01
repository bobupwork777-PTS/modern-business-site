import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";

import { connectDB } from "@/lib/mongodb";
import TechnologyAnalysis from "@/lib/models/TechnologyAnalysis";

import {
    dateKey,
    groupName,
    groupDays
} from "@/lib/watchlist-analysis/shared";

import type {
    Entry
} from "@/lib/watchlist-analysis/shared";

import {
    runDailyReport
} from "@/lib/watchlist-analysis/run";


// ==========================================
// CONFIGURATION
// ==========================================

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;


// ==========================================
// JSON RESPONSE
// ==========================================

function json(body: unknown, status = 200) {

    return NextResponse.json(body, {
        status,
        headers: {
            "Cache-Control": "no-store"
        }
    });

}


// ==========================================
// REQUEST PARAMETERS
// ==========================================

function params(req: NextRequest) {

    const technology =
        req.nextUrl.searchParams
            .get("technology")
            ?.trim() || "";

    const days = Number(
        req.nextUrl.searchParams.get("days") || 30
    );

    return {
        technology,
        days,

        valid:
            technology.length > 0 &&
            technology.length <= 100 &&
            [2, 7, 30, 90].includes(days)
    };

}


// ==========================================
// APPLICATION ORIGIN
// ==========================================

function origin(): string {

    const configuredOrigin =
        process.env.WATCHLIST_APP_ORIGIN?.trim();

    if (configuredOrigin) {

        const url = new URL(configuredOrigin);

        if (
            url.protocol !== "https:" &&
            !(
                process.env.NODE_ENV === "development" &&
                url.protocol === "http:" &&
                ["localhost", "127.0.0.1"].includes(url.hostname)
            )
        ) {
            throw new Error("Invalid WATCHLIST_APP_ORIGIN");
        }

        return url.origin;

    }

    // Local development

    if (process.env.NODE_ENV === "development") {
        return "http://localhost:3000";
    }

    // Vercel production deployment

    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {

        return new URL(
            `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        ).origin;

    }

    // Vercel deployment fallback

    if (process.env.VERCEL_URL) {

        return new URL(
            `https://${process.env.VERCEL_URL}`
        ).origin;

    }

    throw new Error(
        "Unable to determine application origin"
    );

}


// ==========================================
// SAFE ERROR MESSAGE
// ==========================================

function safeError(error: unknown): string {

    let message = error instanceof Error
        ? error.message
        : "Unknown server error";

    const secrets = [
        process.env.GEMINI_API_KEY,
        process.env.MONGODB_URI,
        process.env.CRON_SECRET,
        process.env.WATCHLIST_SESSION_COOKIE
    ];

    for (const secret of secrets) {

        if (secret) {
            message = message
                .split(secret)
                .join("[REDACTED]");
        }

    }

    return message
        .replace(
            /mongodb(?:\+srv)?:\/\/[^\s]+/gi,
            "[REDACTED DATABASE URI]"
        )
        .slice(0, 500);

}


// ==========================================
// GET DAILY ANALYSIS REPORTS
// ==========================================

export async function GET(req: NextRequest) {

    let stage = "Request validation";

    try {

        const {
            technology,
            days,
            valid
        } = params(req);

        if (!valid) {

            return json({
                success: false,
                error: "Invalid technology or days"
            }, 400);

        }


        // ==========================================
        // VERIFY EXISTING USER SESSION
        // ==========================================

        stage = "Session verification";

        const appOrigin = origin();

        const authResponse = await fetch(

            `${appOrigin}/api/watchlist?days=2&page=0`,

            {
                method: "GET",

                headers: {
                    cookie:
                        req.headers.get("cookie") || ""
                },

                cache: "no-store",

                redirect: "manual",

                signal: AbortSignal.timeout(30000)
            }

        );

        if (
            authResponse.status === 401 ||
            authResponse.status === 403 ||
            (
                authResponse.status >= 300 &&
                authResponse.status < 400
            )
        ) {

            return json({
                success: false,
                error: "Unauthorized"
            }, 403);

        }

        if (!authResponse.ok) {

            throw new Error(
                `Watchlist API returned HTTP ${authResponse.status}`
            );

        }

        const authData = await authResponse.json();

        if (!authData.success) {

            return json({
                success: false,
                error: "Unauthorized"
            }, 403);

        }


        // ==========================================
        // CONNECT MONGODB
        // ==========================================

        stage = "MongoDB connection";

        await connectDB();


        // ==========================================
        // DATE RANGE
        // ==========================================

        stage = "Date range calculation";

        const now = new Date();

        const fromDate = new Date(
            now.getTime() -
            (days - 1) * 86400000
        );

        const startDate = dateKey(fromDate);
        const endDate = dateKey(now);

        const technologyName = groupName(technology);

        const escapedTechnology = technologyName.replace(
            /[.*+?^${}()|[\]\\]/g,
            "\\$&"
        );


        // ==========================================
        // RETRIEVE SAVED DAILY REPORTS
        // ==========================================

        stage = "Retrieve analysis reports";

        const reports = await TechnologyAnalysis.find({

            technology: {
                $regex: `^${escapedTechnology}$`,
                $options: "i"
            },

            analysisDate: {
                $gte: startDate,
                $lte: endDate
            }

        })

            .sort({
                analysisDate: -1
            })

            .lean();


        // ==========================================
        // RETURN REPORTS
        // ==========================================

        return json({

            success: true,

            technology: technologyName,

            days,

            startDate,

            endDate,

            totalReports: reports.length,

            reports

        });


    } catch (error) {

        const message = safeError(error);

        console.error(
            "[Watchlist Analysis GET]",
            {
                stage,
                error: message
            }
        );

        return json({

            success: false,

            stage,

            error:
                process.env.NODE_ENV === "development"
                    ? message
                    : "Unable to load analysis reports"

        }, 500);

    }

}


// ==========================================
// POST - GENERATE DAILY GEMINI ANALYSIS
// ==========================================

export async function POST(req: NextRequest) {

    let stage = "Authorization";

    try {

        // ==========================================
        // VERIFY CRON SECRET
        // ==========================================

        const secret =
            process.env.CRON_SECRET || "";

        const supplied =
            req.headers.get("authorization") || "";

        const expected = `Bearer ${secret}`;

        const suppliedBuffer = Buffer.from(supplied);
        const expectedBuffer = Buffer.from(expected);

        if (
            !secret ||

            suppliedBuffer.length !==
                expectedBuffer.length ||

            !timingSafeEqual(
                suppliedBuffer,
                expectedBuffer
            )
        ) {

            return json({
                success: false,
                error: "Unauthorized"
            }, 401);

        }


        // ==========================================
        // READ REQUEST BODY
        // ==========================================

        stage = "Request body validation";

        let body;

        try {

            body = await req.json();

        } catch {

            return json({
                success: false,
                error: "Invalid JSON body"
            }, 400);

        }

        if (!body || typeof body !== "object") {

            return json({
                success: false,
                error: "Invalid request body"
            }, 400);

        }

        const technology =
            typeof body.technology === "string"
                ? body.technology.trim()
                : "";

        const date = body.date;

        const entries = body.entries as Entry[];


        // ==========================================
        // VALIDATE INPUT
        // ==========================================

        if (

            !technology ||

            technology.length > 100 ||

            typeof date !== "string" ||

            !/^\d{4}-\d{2}-\d{2}$/.test(date) ||

            !Array.isArray(entries) ||

            entries.length > 10000 ||

            entries.some(entry =>
                !entry ||
                !entry.job ||
                !Array.isArray(entry.stacks) ||
                entry.stacks.some(
                    stack => typeof stack !== "string"
                )
            )

        ) {

            return json({

                success: false,

                error: "Invalid payload"

            }, 400);

        }

        const parsedDate = new Date(
            `${date}T00:00:00.000Z`
        );

        if (
            Number.isNaN(parsedDate.getTime()) ||
            parsedDate.toISOString().slice(0, 10) !== date
        ) {

            return json({
                success: false,
                error: "Invalid calendar date"
            }, 400);

        }


        // ==========================================
        // GROUP JOBS BY TECHNOLOGY AND DATE
        // ==========================================

        stage = "Group daily jobs";

        const technologyName =
            groupName(technology);

        const dailyGroups = groupDays(
            entries,
            technologyName,
            90
        );

        const day = dailyGroups.find(
            item => item.date === date
        );

        if (!day || !day.jobs.length) {

            return json({

                success: false,

                technology: technologyName,

                date,

                error: "No matching saved jobs for date"

            }, 400);

        }


        // ==========================================
        // CONNECT DATABASE
        // ==========================================

        stage = "MongoDB connection";

        await connectDB();


        // ==========================================
        // RUN GEMINI ANALYSIS
        // ==========================================

        stage = "Gemini daily analysis";

        const report = await runDailyReport(

            technologyName,

            date,

            day.jobs

        );


        // ==========================================
        // RETURN GENERATED REPORT
        // ==========================================

        return json({

            success: true,

            technology: technologyName,

            date,

            totalJobs: day.jobs.length,

            report

        });


    } catch (error) {

        const message = safeError(error);

        console.error(

            "[Watchlist Analysis POST]",

            {
                stage,
                error: message
            }

        );

        return json({

            success: false,

            stage,

            error:
                process.env.NODE_ENV === "development"
                    ? message
                    : "Analysis failed; check server logs"

        }, stage === "Gemini daily analysis" ? 502 : 500);

    }

}