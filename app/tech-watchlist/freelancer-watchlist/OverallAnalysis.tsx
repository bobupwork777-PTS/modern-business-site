'use client';
import { useEffect, useState } from 'react';
type Job={id?:string;freelancerProjectId?:string;title?:string;url?:string};
type Props={technology:string;days:number;entries:Record<string,{job:Job}>;refreshKey?:unknown};
type Report={total:number;coverage:number;categories:{name:string;ids:string[]}[];model:string;generatedAt:string};
function safeUrl(url?:string){try{const u=new URL(url||'');return u.protocol==='https:'&&['freelancer.com','www.freelancer.com'].includes(u.hostname)&&u.pathname.startsWith('/projects/')?u.href:null;}catch{return null;}}
export default function OverallAnalysis({technology,days,entries,refreshKey}:Props){
 const [report,setReport]=useState<Report|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [open,setOpen]=useState<string[]>([]);
 useEffect(()=>{const c=new AbortController();setReport(null);setError('');setOpen([]);setBusy(true);
  fetch('/api/freelancer-watchlist/analysis',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({technology,days,generate:false}),signal:c.signal}).then(async r=>{const d=await r.json();if(!r.ok||!d.success)throw new Error(d.error||'Unable to load analysis');if(!c.signal.aborted)setReport(d.report);}).catch(e=>{if(!c.signal.aborted)setError(e.message);}).finally(()=>{if(!c.signal.aborted)setBusy(false);});return()=>c.abort();
 },[technology,days,refreshKey]);
 async function generate(){setBusy(true);setError('');try{const r=await fetch('/api/freelancer-watchlist/analysis',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({technology,days,generate:true})});const d=await r.json();if(!r.ok||!d.success)throw new Error(d.error||'Analysis failed');setReport(d.report);setOpen([]);}catch(e){setError(e instanceof Error?e.message:'Analysis failed');}finally{setBusy(false);}}
 const lookup=new Map(Object.values(entries).map(e=>[String(e.job.freelancerProjectId||e.job.id),e.job]));
 return <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
  <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-bold">Overall Job Analysis Report</h3><p className="text-xs text-slate-500">{technology} · Last {days} days · Top 10 skills</p></div><button disabled={busy} onClick={()=>void generate()} className="rounded-lg bg-[#0f173b] px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy?'Processing…':'Generate Overall Analysis'}</button></div>
  {error&&<p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
  {!report&&<p className="mt-4 text-sm text-slate-500">{busy?'Loading analysis…':'No current report. Generate an analysis for saved Freelancer projects.'}</p>}
  {report&&<><div className="my-4 grid gap-3 sm:grid-cols-3">{[['Total projects',report.total],['Top skills shown',report.categories.length],['Analysis coverage',`${report.coverage.toFixed(1)}%`]].map(([label,value])=><div key={label} className="rounded-lg border bg-white p-3"><p className="text-xs text-slate-500">{label}</p><p className="text-xl font-bold">{value}</p></div>)}</div>
  <div className="grid gap-3 md:grid-cols-2">{report.categories.map((c,i)=>{const pct=report.total?100*c.ids.length/report.total:0;return <div key={c.name} className="rounded-lg border bg-white p-3"><div className="flex justify-between gap-2 text-xs"><strong>{i+1}. {c.name}</strong><span>{c.ids.length} projects ({pct.toFixed(1)}%)</span></div><div className="my-3 h-2 rounded-full bg-slate-200"><div className="h-2 rounded-full bg-[#76dc40]" style={{width:`${pct}%`}}/></div><button onClick={()=>setOpen(old=>old.includes(c.name)?old.filter(x=>x!==c.name):[...old,c.name])} className="text-xs text-blue-600" aria-expanded={open.includes(c.name)}>▸ View matching projects</button>{open.includes(c.name)&&<ul className="mt-2 space-y-2">{c.ids.map(id=>{const j=lookup.get(id);const url=safeUrl(j?.url);return <li key={id} className="text-xs">{url?<a href={url} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">{j?.title||`Project ${id}`}</a>:j?.title||`Project ${id}`}</li>;})}</ul>}</div>;})}</div>
  <p className="mt-4 border-t pt-3 text-xs text-slate-500">AI model: {report.model} · {new Date(report.generatedAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} · Projects can appear in multiple categories. Coverage measures classified saved projects, not all marketplace projects.</p></>}
 </div>;
}
