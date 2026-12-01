import 'server-only';
import { createHash } from 'node:crypto';
import { connectDB } from '@/lib/mongodb';
import TechnologyAnalysis from '@/lib/models/TechnologyAnalysis';
import { Job, jobKey, groupName, dailyBudgets } from "@/lib/watchlist-analysis/shared";
import { analyze } from './groq';
export async function runDailyReport(technology:string,date:string,input:Job[]){
 await connectDB();
 const jobs=[...new Map(input.map(j=>[jobKey(j),j])).values()].sort((a,b)=>jobKey(a).localeCompare(jobKey(b)));
 const sourceHash=createHash('sha256').update(JSON.stringify({version:1,model:process.env.GROQ_MODEL,jobs})).digest('hex');
 const filter={technology:groupName(technology),analysisDate:date};
 const existing=await TechnologyAnalysis.findOne({...filter,sourceHash}).lean(); if(existing)return existing;
 const result=await analyze(technology,jobs);
 return TechnologyAnalysis.findOneAndUpdate(filter,{$set:{...result,...dailyBudgets(jobs),totalJobs:jobs.length,sourceHash,analyzedAt:new Date()}},{upsert:true,new:true,runValidators:true}).lean();
}
