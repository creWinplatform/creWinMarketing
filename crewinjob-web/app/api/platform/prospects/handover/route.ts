import { NextRequest } from 'next/server';
import { platformDatabase } from '@/lib/platform/database';
import { MarketingStoreError } from '@/lib/platform/errors';
import { credentialEncryptionKey } from '@/lib/platform/credential-key';
import { ProspectHandover } from '@/lib/platform/prospect-handover';
import { coachBody, coachRoute } from '../../coach/shared';
export const dynamic = 'force-dynamic';
// Sales assistant, companies abroad: approved companies go to PortFifty (marked here, two files to import there).
const handle = coachRoute(async (scope, request: NextRequest) => {
  const handover = new ProspectHandover(platformDatabase(), scope, credentialEncryptionKey());
  if (request.method === 'GET') return await handover.read();
  const raw = await coachBody(request);
  switch (raw.action) {
    case 'hand-over': return await handover.handOver(raw);
    case 'take-back': return await handover.takeBack(raw);
    case 'file': return await handover.file(raw);
  }
  throw new MarketingStoreError('Geçersiz satış asistanı işlemi.');
});
export const GET = handle, POST = handle;
