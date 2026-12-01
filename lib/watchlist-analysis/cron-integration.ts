import "server-only";

import type { Entry } from "@/lib/watchlist-analysis/shared";

import {
    groupDays,
    groupName
} from "@/lib/watchlist-analysis/shared";

import {
    runDailyReport
} from "@/lib/watchlist-analysis/run";

type AnalysisResult = {
    technology: string;
    date: string;
    success: boolean;
    error?: string;
};

export async function analyzeSavedEntries(
    entries: Entry[],
    days = 2
): Promise<AnalysisResult[]> {

    const technologies = Array.from(
        new Set(
            entries.flatMap(entry =>
                (entry.stacks || []).map(groupName)
            )
        )
    );

    const results: AnalysisResult[] = [];

    for (const technology of technologies) {

        const dailyGroups = groupDays(
            entries,
            technology,
            days
        );

        for (const day of dailyGroups) {

            try {

                await runDailyReport(
                    technology,
                    day.date,
                    day.jobs
                );

                results.push({
                    technology,
                    date: day.date,
                    success: true
                });

            } catch (error) {

                results.push({
                    technology,
                    date: day.date,
                    success: false,
                    error:
                        error instanceof Error
                            ? error.message
                            : "Unknown analysis error"
                });

            }
        }
    }

    return results;
}