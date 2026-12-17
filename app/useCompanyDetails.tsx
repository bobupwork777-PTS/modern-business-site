import { useEffect, useRef, useState } from "react";

type Details = { name: string; email: string };

export function useCompanyDetails(jobs: { description?: string }[], platform: "upwork" | "freelancer") {
    const [visible, setVisible] = useState(false);
    const cache = useRef(new Map<string, Details>());
    const [results, setResults] = useState(new Map<string, Details>());
    const [error, setError] = useState("");

    useEffect(() => {
        if (!visible) return;
        const controller = new AbortController();
        const pending = [...new Set(jobs.map(job => job.description?.trim() || ""))]
            .filter(text => text && text.length <= 50000 && !cache.current.has(text));

        async function load() {
            setError("");
            for (let i = 0; i < pending.length; i += 5) {
                const descriptions = pending.slice(i, i + 5);
                try {
                    const response = await fetch(`/api/${platform}/company-details`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ descriptions }),
                        signal: controller.signal,
                    });
                    const data = await response.json();
                    if (controller.signal.aborted) return;
                    if (!response.ok || !Array.isArray(data) || data.length !== descriptions.length) {
                        setError(data?.error || "Could not load details");
                        return;
                    }
                    descriptions.forEach((text, index) => cache.current.set(text, data[index]));
                    setResults(new Map(cache.current));
                } catch {
                    if (!controller.signal.aborted) setError("Could not load details");
                    return;
                }
            }
        }
        void load();
        return () => controller.abort();
    }, [visible, jobs, platform]);

    function render(description = "") {
        const text = description.trim();
        const details = results.get(text);
        if (text.length > 50000) return <span>Description too long</span>;
        if (text && !details) return <span className="text-xs">{error || "Reading description…"}</span>;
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
