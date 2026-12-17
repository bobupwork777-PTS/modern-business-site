export type Money = { displayValue?: string; currency?: string };
export type Job = { id?: string; upworkJobId?: string; ciphertext?: string; url?: string; title?: string; description?: string; publishedDateTime?: string; createdDateTime?: string; amount?: Money; hourlyBudgetMin?: Money; hourlyBudgetMax?: Money };
export type Entry = { job: Job; stacks: string[]; firstSeen?: string };
export type Category = { name: string; jobIds: string[]; jobCount: number; percentage: number };
export type Report = { technology: string; analysisDate: string; totalJobs: number; averageHourly: number | null; averageFixed: number | null; categories: Category[]; sourceHash: string; model: string; analyzedAt: string };
export function jobUrl(job: Job): string | null {
 if (job.url) { try { const u = new URL(job.url, 'https://www.upwork.com'); if (u.protocol === 'https:' && ['upwork.com','www.upwork.com'].includes(u.hostname) && /^\/(?:jobs\/|freelance-jobs\/apply\/)/.test(u.pathname)) return u.href; } catch {} }
 for (const id of [job.ciphertext, job.id]) if (id && /^~[a-zA-Z0-9]+$/.test(id)) return `https://www.upwork.com/jobs/${id}`;
 return null;
}
export function jobKey(j: Job) { return jobUrl(j)?.match(/~[a-zA-Z0-9]+/)?.[0] || j.upworkJobId || j.ciphertext || j.id || j.url || `${j.title}|${j.publishedDateTime || j.createdDateTime}|${j.description}`; }
export function dateKey(date: Date) { const p = new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date); const get=(k:string)=>p.find(x=>x.type===k)?.value; return `${get('year')}-${get('month')}-${get('day')}`; }
export function groupName(name: string) { const n=name.trim().toLowerCase(); if(['wix','velo','wix studio','wix velo'].includes(n)) return 'wix studio'; if(['relume','finsweet','webflow'].includes(n)) return 'webflow'; if(['ghl','go high level','gohighlevel'].includes(n)) return 'gohighlevel'; return n; }
function money(m?: Money) { if(!m?.displayValue || (m.currency && m.currency.toUpperCase()!=='USD')) return null; const v=Number(m.displayValue.replace(/[$,\s]/g,'')); return Number.isFinite(v)&&v>0?v:null; }
function mean(a:number[]) {return a.length ? Number((a.reduce((s,v)=>s+v,0)/a.length).toFixed(2)):null;}
export function dailyBudgets(jobs: Job[]) { const h:number[]=[], f:number[]=[]; for(const j of jobs){const a=money(j.hourlyBudgetMin),b=money(j.hourlyBudgetMax),c=money(j.amount); if(a!==null&&b!==null)h.push((a+b)/2); else if(a!==null||b!==null)h.push((a??b)!); if(c!==null)f.push(c);} return {averageHourly:mean(h),averageFixed:mean(f)}; }
export function groupDays(entries: Entry[], technology:string, days:number) { const now=new Date(); const min=dateKey(new Date(now.getTime()-(days-1)*86400000)); const max=dateKey(now); const groups=new Map<string,Map<string,Job>>(); for(const e of entries){if(!e.stacks.some(s=>groupName(s)===groupName(technology)))continue; const t=Date.parse(e.job.publishedDateTime||e.job.createdDateTime||''); if(!Number.isFinite(t)||t>now.getTime())continue; const d=dateKey(new Date(t)); if(d<min||d>max)continue; if(!groups.has(d))groups.set(d,new Map()); groups.get(d)!.set(jobKey(e.job),e.job); } return [...groups].sort(([a],[b])=>b.localeCompare(a)).map(([date,jobs])=>({date,jobs:[...jobs.values()]})); }
