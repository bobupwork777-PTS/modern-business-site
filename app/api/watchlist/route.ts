import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { connectDB } from '@/lib/mongodb';
import WatchlistJob from '@/lib/models/WatchlistJob';
export const runtime='nodejs';
export const dynamic='force-dynamic';
// IMPORTANT: protect /api/watchlist with the same session/permission middleware as the existing dashboard.
export async function GET(req: NextRequest) {
  try {
    await connectDB();
    // Match your existing hashed LoginSession implementation; configure the real cookie name.
    const cookieName=process.env.WATCHLIST_SESSION_COOKIE;
    const token=cookieName ? req.cookies.get(cookieName)?.value : undefined;
    if (!cookieName) return NextResponse.json({success:false,error:'WATCHLIST_SESSION_COOKIE is not configured'},{status:503});
    if (!token) return NextResponse.json({success:false,error:'Unauthorized'},{status:401});
    const session=await mongoose.connection.db!.collection('loginsessions').findOne({tokenHash:createHash('sha256').update(token).digest('hex'),expiresAt:{$gt:new Date()}});
    if (!session) return NextResponse.json({success:false,error:'Unauthorized'},{status:401});
    const p=req.nextUrl.searchParams;
    const days=Math.min(180,Math.max(1,Number(p.get('days'))||60));
    const page=Math.max(0,Math.floor(Number(p.get('page'))||0));
    const size=250;
    const docs=await WatchlistJob.find({publishedDateTime:{$gte:new Date(Date.now()-days*86400000)}}).sort({publishedDateTime:-1,_id:-1}).skip(page*size).limit(size+1).lean();
    const state=await mongoose.connection.db!.collection('watchlist_sync_state').findOne({key:'daily'});
    const lastRun=Object.fromEntries(Object.entries(state?.lastRun||{}).map(([k,v])=>[k.replace(/\uFF0E/g,'.').replace(/\uFF04/g,'$'),v]));
    const entries=docs.slice(0,size).map((j:any)=>({job:{...j,id:j.upworkJobId},stacks:j.skillGroups||[],firstSeen:j.firstSeenAt}));
    return NextResponse.json({success:true,entries,lastRun,hasMore:docs.length>size,syncStatus:state?.status||'not-run',lastSuccessfulAt:state?.lastSuccessfulAt||null},{headers:{'Cache-Control':'no-store'}});
  } catch(e) { console.error(e); return NextResponse.json({success:false,error:'Unable to read watchlist'},{status:500}); }
}
