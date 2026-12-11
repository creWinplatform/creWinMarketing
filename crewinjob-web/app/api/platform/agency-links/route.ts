import { NextRequest, NextResponse } from 'next/server';
import { getPlatformAccess } from '@/lib/platform/workspace-server';
import { platformDatabase } from '@/lib/platform/database';
import { AgencyClient } from '@/lib/platform/agency';
import { MarketingStoreError } from '@/lib/platform/marketing-store';
import { hasSameRequestOrigin } from '@/lib/platform/request-origin';
import { readAuthenticationJson } from '@/lib/platform/request-json';
import { logUnexpected } from '@/lib/platform/server-log';
export const dynamic='force-dynamic';
// The client project's owner: agency requests and links for the current project.
async function handle(request:NextRequest){
  const headers={'Cache-Control':'private, no-store'};
  try{
    const access=await getPlatformAccess();if(!access||access.identity.mode!=='platform')return NextResponse.json({error:'Proje oturumu gerekli.'},{status:403,headers});
    const service=new AgencyClient(platformDatabase(),{subject:access.subject,organizationId:access.identity.organizationId,projectId:access.identity.projectId});
    if(request.method==='GET')return NextResponse.json({items:await service.list()},{headers});
    if(!hasSameRequestOrigin(request))return NextResponse.json({error:'İstek kaynağı geçersiz.'},{status:403,headers});
    const input=await readAuthenticationJson(request);if(!input||typeof input!=='object'||Array.isArray(input))throw new MarketingStoreError('Geçersiz istek.');
    if(input.action==='decide')return NextResponse.json({items:await service.decide(input)},{headers});
    if(input.action==='remove')return NextResponse.json({items:await service.remove(input)},{headers});
    throw new MarketingStoreError('Geçersiz işlem.');
  }catch(error){logUnexpected('api/platform/agency-links',error);return NextResponse.json({error:error instanceof MarketingStoreError?error.message:'Ajans bağlantısı işlenemedi.'},{status:error instanceof MarketingStoreError?error.status:400,headers});}
}
export const GET=handle,POST=handle;
