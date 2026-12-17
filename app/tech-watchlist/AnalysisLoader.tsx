'use client';

type LoaderProps = { title?: string; description?: string; fullScreen?: boolean };

export default function AnalysisLoader({ title = 'Loading data', description = 'Retrieving the latest information...', fullScreen = false }: LoaderProps) {
    return (
        <div role="status" aria-live="polite" className={fullScreen ? 'fixed inset-0 z-[9999] flex items-center justify-center bg-[#0F173B]/95 p-4' : 'flex min-h-[220px] items-center justify-center rounded-xl bg-[#0F173B] p-5'}>
            <div className="w-full max-w-md text-center">
                <div className="relative mx-auto mb-5 h-16 w-16" aria-hidden="true">
                    <div className="absolute inset-0 rounded-full border-4 border-slate-700" />
                    <div className="absolute inset-0 animate-spin motion-reduce:animate-none rounded-full border-4 border-transparent border-t-[#76DC40] border-r-[#76DC40]" />
                    <div className="absolute inset-0 flex items-center justify-center">
                        <svg viewBox="0 0 24 24" fill="none" className="h-7 w-7 text-[#76DC40]" stroke="currentColor" strokeWidth="2"><path d="M3 17l6-6 4 4 8-10M15 5h6v6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    </div>
                </div>
                <h3 className="text-lg font-semibold text-white">{title}</h3>
                <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-slate-300">{description}</p>
                <div className="mt-5 flex justify-center gap-2" aria-hidden="true">{[0, 150, 300].map(delay => <span key={delay} className="h-2 w-2 animate-bounce motion-reduce:animate-none rounded-full bg-[#76DC40]" style={{ animationDelay: `${delay}ms` }} />)}</div>
                <p className="mt-5 text-[10px] font-semibold tracking-[0.2em] text-[#76DC40]">PHOENIX MARKET INTELLIGENCE</p>
            </div>
        </div>
    );
}
