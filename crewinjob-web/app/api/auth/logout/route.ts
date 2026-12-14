import { NextResponse } from 'next/server';
import { COOKIE_NAME, SIGNED_IN_MARK }  from '@/lib/auth';

// Next 14 route içindeki fetch'leri (agent modülleri dahil) veri önbelleğine alabilir → bayat login token'ı; kapat.
export const fetchCache = 'force-no-store';

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE_NAME, '', { maxAge: 0, path: '/' });
  res.cookies.set(SIGNED_IN_MARK, '', { maxAge: 0, path: '/' });
  return res;
}
