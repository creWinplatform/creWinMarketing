import { NextRequest, NextResponse } from 'next/server';

// Public sağlık kontrolü (Docker healthcheck / uptime izleme) — hiçbir gizli bilgi döndürmez.
// /api/health          süreç ayakta mı (Docker healthcheck bunu kullanır; veritabanı kesintisinde konteyner yeniden başlamaz)
// /api/health?ready=1  veritabanı da yanıt veriyor mu: hazır değilse 503 (yük dengeleyici / uptime izleme için)
export const dynamic = 'force-dynamic';
// Next 14 route içindeki fetch'leri (agent modülleri dahil) veri önbelleğine alabilir → bayat login token'ı; kapat.
export const fetchCache = 'force-no-store';

const READY_TIMEOUT_MS = 5000;

export async function GET(request: NextRequest) {
  const ts = new Date().toISOString();
  if (request.nextUrl.searchParams.get('ready') !== '1') return NextResponse.json({ ok: true, ts });
  const { databaseReady } = await import('@/lib/platform/database-ready');
  const database = await databaseReady(READY_TIMEOUT_MS);
  return NextResponse.json({ ok: database === 'ok', database, ts }, { status: database === 'ok' ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
