import {NextRequest,NextResponse} from 'next/server';
import {getPlatformAccess} from '@/lib/platform/workspace-server';
import {platformDatabase} from '@/lib/platform/database';
import {credentialEncryptionKey} from '@/lib/platform/credential-key';
import {SesProvider} from '@/lib/platform/ses-provider';
import {MarketingStoreError} from '@/lib/platform/marketing-store';
import {hasSameRequestOrigin} from '@/lib/platform/request-origin';
import {readAuthenticationJson} from '@/lib/platform/request-json';
import { logUnexpected } from '@/lib/platform/server-log';
export const dynamic='force-dynamic',maxDuration=30;
async function handle(request:NextRequest){
  const headers={'Cache-Control':'private, no-store'};
  try{
    const access=await getPlatformAccess('connections.manage');if(!access||access.identity.mode!=='platform')return NextResponse.json({error:'Proje erişimi gerekli.'},{status:403,headers});
    const provider=new SesProvider(platformDatabase(),{subject:access.subject,organizationId:access.identity.organizationId,projectId:access.identity.projectId},credentialEncryptionKey());
    if(request.method==='GET')return NextResponse.json(await provider.get(),{headers});
    if(!hasSameRequestOrigin(request))return NextResponse.json({error:'İstek kaynağı geçersiz.'},{status:403,headers});
    const input=await readAuthenticationJson(request);if(!input||typeof input!=='object'||Array.isArray(input))throw new MarketingStoreError('Geçersiz SES isteği.');
    if(input.action==='save')return NextResponse.json(await provider.save(input),{headers});
    if(input.action==='verify')return NextResponse.json(await provider.verify(input.expectedRevision),{headers});
    throw new MarketingStoreError('Geçersiz SES işlemi.');
  }catch(error){logUnexpected('api/platform/ses',error);return NextResponse.json({error:error instanceof MarketingStoreError?error.message:'SES işlemi tamamlanamadı.'},{status:error instanceof MarketingStoreError?error.status:400,headers});}
}
export const GET=handle,POST=handle;
