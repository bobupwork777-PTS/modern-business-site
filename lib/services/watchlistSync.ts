import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { connectDB } from '@/lib/mongodb';
import Skill from '@/lib/models/Skill';
import WatchlistJob from '@/lib/models/WatchlistJob';
import { fetchUpworkPage } from './watchlistUpwork';

const GROUPS: Record<string, string[]> = {
  'Wix Studio': ['wix','velo','wix studio','wix velo'],
  Webflow: ['relume','finsweet','webflow'],
  GoHighLevel: ['ghl','go high level','gohighlevel']
};
const normalize = (s: string) => s.trim().toLowerCase();
const group = (s: string) => Object.keys(GROUPS).find(k => GROUPS[k].includes(normalize(s))) || s;
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export async function syncWatchlist(origin: string) {
  await connectDB();
  await WatchlistJob.createIndexes();
  const state = mongoose.connection.db!.collection('watchlist_sync_state');
  const owner = randomUUID(), started = new Date(), deadline = Date.now() + 240_000;
  try {
    await state.createIndex({ key: 1 }, { unique: true });
    await state.updateOne({ key: 'daily' }, { $setOnInsert: { key: 'daily', lockedUntil: new Date(0) } }, { upsert: true });
  } catch (e) { if ((e as {code?:number}).code !== 11000) throw e; }
  const lock = await state.updateOne({ key: 'daily', lockedUntil: { $lte: started } }, { $set: { owner, lockedUntil: new Date(Date.now()+360_000), startedAt: started, status: 'running' } });
  if (!lock.modifiedCount) return { success: false, busy: true, errors: ['Another sync is running.'] };
  const errors: string[] = []; const unique = new Set<string>(); let completed = 0;
  try {
    const docs = await Skill.collection.find({ active: true }).sort({ name: 1 }).toArray();
    const groups = new Map<string, Set<string>>();
    for (const doc of docs) {
      if (typeof doc.name !== 'string' || !doc.name.trim()) continue;
      const key = group(doc.name), terms = groups.get(key) || new Set<string>();
      for (const term of [doc.normalizedName || doc.name, ...(Array.isArray(doc.aliases) ? doc.aliases : [])]) if (typeof term === 'string' && term.trim()) terms.add(normalize(term));
      groups.set(key, terms);
    }
    const cutoff = started.getTime() - 48*3600_000;
    for (const [label, terms] of groups) {
      let complete = true;
      try {
        // Search separately so OR/AND behavior of comma-separated filters cannot lose jobs.
        for (const term of terms) {
          let after = '0', loaded = 0, ended = false;
          const cursors = new Set<string>(); const signatures = new Set<string>();
          for (let page=0; page<200; page++) {
            if (Date.now() > deadline) throw new Error('Sync time budget exceeded');
            if (cursors.has(after)) throw new Error('Repeated pagination cursor');
            cursors.add(after); await sleep(2000);
            const raw = await fetchUpworkPage(origin, new URLSearchParams({ first:'50', q:'', skills:term, after, countries:'', paymentVerified:'all', applicants:'all', previousClient:'false', postedDays:'2' }));
            const candidates = [raw,raw.jobs,raw.results,raw.items,raw.nodes,raw.edges,raw.data,raw.data?.jobs,raw.data?.results,raw.data?.items,raw.data?.edges,raw.jobs?.edges,raw.jobs?.nodes,raw.data?.jobs?.edges,raw.data?.jobs?.nodes,raw.data?.nodes];
            const arr = candidates.find(Array.isArray); if (!arr) throw new Error('Unknown Upwork response shape');
            const jobs = arr.map((x:any)=>x.node || x);
            const sig = JSON.stringify(jobs.map((j:any)=>j.ciphertext || j.id || j.url).sort());
            if (jobs.length && signatures.has(sig)) throw new Error('Repeated Upwork page'); signatures.add(sig);
            const ops = new Map<string, any>();
            for (const j of jobs) {
              const id = String(j.ciphertext || j.id || '').trim();
              const date = new Date(j.publishedDateTime || j.createdDateTime || '');
              if (!id || !Number.isFinite(date.getTime()) || date.getTime()<cutoff || date.getTime()>started.getTime()) continue;
              const fields: Record<string,unknown> = { publishedDateTime: date, lastSyncedAt: new Date() };
              for (const k of ['ciphertext','title','description','url','jobType','amount','hourlyBudgetMin','hourlyBudgetMax','totalApplicants','client']) if (j[k] != null) fields[k]=j[k];
              if (!fields.title) fields.title='Untitled job';
              ops.set(id,{ updateOne: { filter:{upworkJobId:id}, update:{ $set:fields, $setOnInsert:{firstSeenAt:started}, $addToSet:{skills:term,skillGroups:label} }, upsert:true } });
            }
            if (ops.size) { await WatchlistJob.bulkWrite([...ops.values()],{ordered:false}); for (const id of ops.keys()) unique.add(id); }
            loaded += jobs.length;
            const containers=[raw,raw.jobs,raw.results,raw.data,raw.data?.jobs,raw.data?.results,raw.pagination,raw.meta].filter(Boolean);
            const info=containers.map(x=>x.pageInfo ?? x.pagination).find(Boolean);
            const totalRaw=containers.map(x=>x.totalCount ?? x.totalResults ?? x.total).find(x=>x!=null && Number.isFinite(Number(x))); const total=totalRaw==null?undefined:Number(totalRaw);
            const next=info?.endCursor ?? info?.nextCursor ?? info?.nextOffset ?? raw.nextCursor ?? raw.nextOffset ?? raw.data?.nextCursor ?? raw.data?.nextOffset;
            if (info?.hasNextPage===false || (info?.hasNextPage!==true && total!==undefined && loaded>=total)) { ended=true; break; }
            if (!jobs.length) { if (info?.hasNextPage===true || (total!==undefined && loaded<total)) throw new Error('Pagination ended early'); ended=true; break; }
            if (next!=null && String(next)!=='') after=String(next);
            else if (info?.hasNextPage===true || (total!==undefined && loaded<total) || jobs.length>=50) after=String(loaded);
            else { ended=true; break; }
          }
          if (!ended) throw new Error('Page limit reached');
        }
      } catch(e) { complete=false; errors.push(`${label}: ${e instanceof Error?e.message:'Sync failed'}`); }
      if (complete) { completed++; await state.updateOne({key:'daily',owner},{ $set:{ [`lastRun.${label.replace(/\./g,'\uFF0E').replace(/\$/g,'\uFF04')}`]: new Date() } }); }
      if (!complete) break; // avoid repeated authentication/rate-limit errors; saved pages remain
    }
    if (completed !== groups.size && !errors.length) errors.push('Some groups were not scanned');
    return {success:errors.length===0, jobs:unique.size, completedGroups:completed, totalGroups:groups.size, errors};
  } catch(e) { errors.push(e instanceof Error?e.message:'Sync failed'); return {success:false,jobs:unique.size,completedGroups:completed,errors}; }
  finally { await state.updateOne({key:'daily',owner},{ $set:{lockedUntil:new Date(0),finishedAt:new Date(),status:errors.length?'partial':'success',errors, jobs:unique.size}, ...(errors.length?{}:{$currentDate:{lastSuccessfulAt:true}}) }); }
}
