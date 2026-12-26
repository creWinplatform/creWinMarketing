import { NextRequest } from 'next/server';
import { platformDatabase } from '@/lib/platform/database';
import { MarketingStoreError } from '@/lib/platform/errors';
import { credentialEncryptionKey } from '@/lib/platform/credential-key';
import { ProspectHandover } from '@/lib/platform/prospect-handover';
import { RESULTS_LIMITS } from '@/lib/platform/prospect-handover-types';
import { coachBody, coachRoute } from '../../coach/shared';
export const dynamic = 'force-dynamic';
// Sales assistant, the optional bridge to PortFifty: approved companies go there (marked here, two files to import there)
// and its results file comes back. That file may be long, and JSON escapes its quotes and line ends.
const handle = coachRoute(async (scope, request: NextRequest) => {
  const handover = new ProspectHandover(platformDatabase(), scope, credentialEncryptionKey());
  if (request.method === 'GET') return await handover.read();
  const raw = await coachBody(request, RESULTS_LIMITS.bytes * 2);
  switch (raw.action) {
    case 'connect': return await handover.connect(raw);
    case 'results': return await handover.loadResults(raw);
    case 'hand-over': return await handover.handOver(raw);
    case 'take-back': return await handover.takeBack(raw);
    case 'file': return await handover.file(raw);
  }
  throw new MarketingStoreError('Geçersiz satış asistanı işlemi.');
});
export const GET = handle, POST = handle;
