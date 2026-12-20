import { NextResponse } from 'next/server';
import path from 'path';
import { agentRoot } from '@/lib/data-dir';

export const dynamic = 'force-dynamic';
// Next 14 route içindeki fetch'leri (agent modülleri dahil) veri önbelleğine alabilir → bayat login token'ı; kapat.
export const fetchCache = 'force-no-store';

const nativeRequire = eval('require') as NodeRequire;
function agentModule(relPath: string) {
  return nativeRequire(path.join(agentRoot(), relPath));
}

/** WhatsApp ve Telegram yapılandırma durumunu döndürür (gizli bilgiler maskelenir) */
export async function GET() {
  try {
    const send = agentModule('modules/messaging-send.js');
    const config = send.getConfigStatus();
    return NextResponse.json(config);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Bilinmeyen hata';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
