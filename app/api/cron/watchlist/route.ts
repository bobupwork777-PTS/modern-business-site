import { NextRequest, NextResponse } from 'next/server';
import { syncWatchlist } from '@/lib/services/watchlistSync';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=300;
export async function GET(req: NextRequest) {
  const secret=process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return NextResponse.json({success:false,error:'Unauthorized'},{status:401});
  try { const result=await syncWatchlist(req.nextUrl.origin); return NextResponse.json(result,{status:result.success?200:result.busy?409:503}); }
  catch(e) { console.error('Watchlist sync',e); return NextResponse.json({success:false,error:'Sync failed'},{status:500}); }
}
