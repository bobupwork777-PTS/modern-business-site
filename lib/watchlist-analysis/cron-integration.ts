// Import into your existing authenticated cron AFTER the job sync has completed.
import 'server-only';
import { Entry,groupDays,groupName } from './shared';
import { runDailyReport } from './run';
export async function analyzeSavedEntries(entries:Entry[],days=2){
 const technologies=[...new Set(entries.flatMap(e=>e.stacks.map(groupName)))];
 const results=[];
 for(const technology of technologies){for(const day of groupDays(entries,technology,days)){try{await runDailyReport(technology,day.date,day.jobs);results.push({technology,date:day.date,success:true});}catch(e){results.push({technology,date:day.date,success:false,error:e instanceof Error?e.message:'Unknown error'});}}}
 return results;
}
