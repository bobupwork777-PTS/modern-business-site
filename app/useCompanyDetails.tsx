import { useEffect, useRef, useState } from "react";

type Details = { name: string; email: string };

export function useCompanyDetails(jobs: { description?: string }[], platform: "upwork" | "freelancer") {
    const [visible, setVisible] = useState(false);
    const cache = useRef(new Map<string, Details>());
    const [results, setResults] = useState(new Map<string, Details>());
    const [failures, setFailures] = useState(new Map<string, string>());
    const [retry, setRetry] = useState(0);

    useEffect(() => {
        if (!visible) return;
        const controller = new AbortController();
        const pending = [...new Set(jobs.map(job => job.description?.trim() || ""))]
            .filter(text => text && text.length <= 50000 && !cache.current.has(text));

        async function load() {
            setFailures(new Map());
            const failed = new Map<string, string>();
            const batches: string[][] = [];
            for (let i = 0; i < pending.length; i += 5) {
                batches.push(pending.slice(i, i + 5));
            }

            let consecutiveFailures = 0;
            for (const descriptions of batches) {
                let rows: (Details | null)[] = [];
                for (let attempt = 0; attempt < 2; attempt++) {
                    if (controller.signal.aborted) return;
                    try {
                        const response = await fetch(`/api/${platform}/company-details`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ descriptions, retry: attempt > 0 }),
                            signal: controller.signal,
                        });
                        const data = await response.json().catch(() => null);
                        if (controller.signal.aborted) return;
                        if ([401, 403, 429, 503].includes(response.status)) {
                            for (const text of pending) {
                                if (!cache.current.has(text) && !failed.has(text)) {
                                    failed.set(text, data?.error || "Analysis paused");
                                }
                            }
                            setFailures(new Map(failed));
                            return;
                        }
                        if (response.ok && Array.isArray(data) && data.length === descriptions.length) {
                            rows = data;
                            break;
                        }
                        if (response.status < 500) break;
                    } catch {
                        if (controller.signal.aborted) return;
                    }
                    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 1500));
                }

                if (controller.signal.aborted) return;
                const missing: string[] = [];
                descriptions.forEach((text, index) => {
                    const row = rows[index];
                    if (row) cache.current.set(text, row);
                    else missing.push(text);
                });
                // Retry incomplete model output separately from successful rows.
                if (rows.length && descriptions.length > 1 && missing.length < descriptions.length) {
                    for (const text of missing) batches.push([text]);
                } else {
                    for (const text of missing) failed.set(text, "Analysis incomplete");
                }
                setResults(new Map(cache.current));
                consecutiveFailures = missing.length === descriptions.length ? consecutiveFailures + 1 : 0;
                if (consecutiveFailures >= 3) {
                    for (const text of pending) {
                        if (!cache.current.has(text) && !failed.has(text)) failed.set(text, "Analysis paused");
                    }
                    setFailures(new Map(failed));
                    return;
                }
                setFailures(new Map(failed));
            }
        }
        void load();
        return () => controller.abort();
    }, [visible, jobs, platform, retry]);

    function render(description = "") {
        const text = description.trim();
        const details = results.get(text);
        if (text.length > 50000) return <span>Description too long</span>;
        const failure = failures.get(text);
        if (text && !details && failure) return (
            <div className="w-40 text-xs text-amber-800">
                {failure}
                <button type="button" onClick={() => setRetry(value => value + 1)}
                    className="block font-semibold text-blue-700 underline">
                    Retry unfinished jobs
                </button>
            </div>
        );
        if (text && !details) return <span className="text-xs">Reading description…</span>;
        return (
            <dl className="w-40 text-left text-[11px] leading-4 text-slate-800 [overflow-wrap:anywhere]">
                <dt className="font-semibold">Company Name</dt>
                <dd className={details?.name ? "font-bold text-green-800" : "text-slate-500"}>{details?.name || "Not found"}</dd>
                <dt className="mt-1 font-semibold">Company Email</dt>
                <dd className={details?.email ? "font-bold text-green-800" : "text-slate-500"}>{details?.email || "Not found"}</dd>
            </dl>
        );
    }

    return { visible, toggle: () => setVisible(value => !value), render };
}
