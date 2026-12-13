import { platformDatabase } from '@/lib/platform/database';
import { MarketingStoreError } from '@/lib/platform/errors';
import { credentialEncryptionKey } from '@/lib/platform/credential-key';
import { AdLeads } from '@/lib/platform/ad-leads';
import { coachBody,coachRoute } from '../coach/shared';
export const dynamic='force-dynamic';
export const maxDuration=40;
// Leads from a Meta lead ad's instant form: listed, fetched on demand, marked and deleted by the people who manage ads.
const handle=coachRoute(async(scope,request)=>{
  const leads=new AdLeads(platformDatabase(),scope,credentialEncryptionKey());
  if(request.method==='GET')return await leads.list(new URL(request.url).searchParams.get('planId'));
  const raw=await coachBody(request);
  if(raw.action==='sync')return await leads.sync(raw.planId);
  if(raw.action==='state')return await leads.update(raw);
  if(raw.action==='delete')return await leads.remove(raw);
  throw new MarketingStoreError('Geçersiz form kaydı işlemi.');
},'api/platform/ad-leads');
export const GET=handle,POST=handle;
