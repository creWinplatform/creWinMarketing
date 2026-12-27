import { mapSeries } from '../db/async-array';
import type { Db } from '../db/client';
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { PlatformRepository } from './repository';
import { MarketingStoreError, type MarketingScope } from './marketing-store';
import { decryptCredentials, encryptCredentials } from './credential-envelope';
import { AD_LIMITS, AD_OBJECTIVES, AD_SPECIAL_CATEGORIES, type AdPlanState, type AdPlanView, type AdTargeting, type AdsSnapshot } from './ad-types';
import { AD_CONNECTION, GoogleAdsClient, LinkedInAdsClient, TikTokAdsClient, AppleSearchAdsClient, appleSearchToken, normalizeAppleSearch, tiktokAdvertiserId, planApp, planGeo, planMessaging, isWhatsAppLink, planLeadForm, LEAD_QUESTIONS, LEAD_FORM_LINK, type LeadFormPlan, type AppleSearchCredentials, type PlanApp, adHttp, googleAdsConfigured, googleCustomerId, linkedInAccountId, type AdHttp, type AdProvider, type ProviderPlan } from './ad-providers';
import { refreshGoogleCredentials } from './google-client';
import { endAdPermission } from './ad-permission';
import type { StoredCredentials } from './credential-envelope';
import { realWebsite } from './site';

type AdCredentials={accessToken:string;refreshToken:string;adAccountId:string;currency:string;name:string;status:number|string|null;timezone:string|null;checkedAt:string;googleOAuth?:boolean;expiresAt?:number;apple?:AppleSearchCredentials};
const PROVIDER_NAME:Record<AdProvider,string>={meta:'Meta',google:'Google Ads',linkedin:'LinkedIn',tiktok:'TikTok',apple_search:'Apple Search Ads'};
export type AdPlanRow={app_json:string|null;lead_form_id?:string|null;leads_synced_at?:string|null;id:string;provider:AdProvider;connection_id:string;name:string;objective:typeof AD_OBJECTIVES[number];special_category:typeof AD_SPECIAL_CATEGORIES[number];daily_budget_minor:number;currency:string;start_date:string;end_date:string;countries_json:string;link_url:string;state:AdPlanState;digest:string;approved_by:string|null;approved_digest:string|null;approved_at:string|null;provider_campaign_id:string|null;provider_adset_id:string|null;last_error:string|null;spend_minor:number|null;spend_checked_at:string|null;impressions:number|null;clicks:number|null;revision:number;updated_at:string};
type Plan=AdPlanRow;
// One Graph API call. The token travels only in the Authorization header; the host is fixed.
export type AdGraph=(method:'GET'|'POST',path:string,token:string,params?:Record<string,string>)=>Promise<Record<string,unknown>>;
const version=()=>{const value=process.env.PLATFORM_META_ADS_GRAPH_VERSION||'v25.0';return /^v\d{1,3}\.\d$/.test(value)?value:'v25.0';};
export const metaAdsGraph:AdGraph=async(method,path,token,params={})=>{
  if(!/^(act_\d{1,20}|\d{1,25})(\/(campaigns|adsets|insights|adimages|adcreatives|ads|advideos|leadgen_forms|leads))?$/.test(path))throw new Error('Invalid ad path.');
  const url=new URL(`https://graph.facebook.com/${version()}/${path}`);if(method==='GET')for(const [key,value] of Object.entries(params))url.searchParams.set(key,value);
  const response=await fetch(url,{method,headers:{Authorization:`Bearer ${token}`,Accept:'application/json',...(method==='POST'?{'Content-Type':'application/x-www-form-urlencoded'}:{})},body:method==='POST'?new URLSearchParams(params):undefined,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
  const text=await response.text();let payload:Record<string,unknown>={};try{payload=JSON.parse(text.slice(0,65536));}catch{payload={};}
  if(!response.ok||payload.error)throw new Error('Meta reklam isteği reddedildi.');return payload;
};
// Currencies Meta bills without a fractional part; everything else uses cents.
const ZERO_DECIMAL=new Set(['CLP','COP','CRC','HUF','ISK','IDR','JPY','KRW','PYG','TWD','VND']);
export const adMinorUnit=(currency:string)=>ZERO_DECIMAL.has(currency)?1:100;
const DATE=/^\d{4}-\d{2}-\d{2}$/,COUNTRY=/^[A-Z]{2}$/;
const days=(from:string,to:string)=>Math.round((Date.parse(`${to}T00:00:00Z`)-Date.parse(`${from}T00:00:00Z`))/86400000)+1;
// The promoted app is part of the approved content; plans without one keep their original digest.
export const digestOf=(plan:Pick<Plan,'name'|'objective'|'special_category'|'daily_budget_minor'|'currency'|'start_date'|'end_date'|'countries_json'|'link_url'|'connection_id'>&{app_json?:string|null})=>createHash('sha256').update(JSON.stringify([plan.connection_id,plan.name,plan.objective,plan.special_category,plan.daily_budget_minor,plan.currency,plan.start_date,plan.end_date,plan.countries_json,plan.link_url,...(plan.app_json?[plan.app_json]:[])])).digest('hex');
export const adsLaunchEnabled=()=>process.env.PLATFORM_ADS_ENABLED==='1';

// Ad management. A project connects its own Meta ad account and sets a daily and monthly cap. Plans are written by
// the team, approved on their exact content, and created on Meta as PAUSED. Starting delivery needs a second explicit
// go-ahead, the server switch, an unchanged approval and the caps. Pausing is always possible. Spend is shown only as
// Meta reports it; nothing here promises results.
export class ProjectAds{
  repo:PlatformRepository;
  constructor(public db:Db,public scope:MarketingScope,public key:string,public graph:AdGraph=metaAdsGraph,public provider:AdProvider='meta',public http:AdHttp=adHttp,public refreshGoogle:typeof refreshGoogleCredentials=refreshGoogleCredentials){this.repo=new PlatformRepository(db);}
  args(){return [this.scope.organizationId,this.scope.projectId] as const;}
  protected async can(permission:'read'|'content.write'|'campaign.approve'|'connections.manage'){return await this.repo.can(this.scope.subject,...this.args(),permission);}
  private async manager(){return await this.can('connections.manage')&&await this.can('campaign.approve');}
  async authorize(need:'read'|'content.write'|'campaign.approve'|'manage'='read'){
    if(!await this.can('read')||(await this.repo.workspace(this.scope.subject,...this.args()))?.project.productPack!=='standard')throw new MarketingStoreError('Reklam yönetimi için standart proje erişimi gerekli.',403);
    if(need==='manage'?!await this.manager():need!=='read'&&!await this.can(need))throw new MarketingStoreError(need==='manage'?'Reklam hesabı ve bütçe tavanı için bağlantı yönetimi ve onay yetkisi gerekli.':need==='campaign.approve'?'Reklam planlarını yalnız onay yetkisi olan ekip üyeleri onaylayabilir.':'Bu işlem için içerik yazma yetkisi gerekir.',403);
  }
  protected async audit(operation:string){await this.db.prepare('INSERT INTO platform_audit(actor_id,organization_id,project_id,operation,created_at) VALUES(?,?,?,?,?)').run(this.scope.subject,...this.args(),operation,new Date().toISOString());}
  private async connection(id?:string){return await this.db.prepare(`SELECT id,integration_id,account_name,encrypted_credentials FROM platform_connections WHERE organization_id=? AND project_id=? AND provider=? AND active=1${id?' AND id=?':''} ORDER BY updated_at DESC LIMIT 1`).get(...this.args(),AD_CONNECTION[this.provider],...(id?[id]:[])) as {id:string;integration_id:string;account_name:string;encrypted_credentials:string}|undefined;}
  // A project has one row per ad account: an account connected before keeps its row, and with it the history of its plans.
  private async rowId(account:string){return (await this.db.prepare('SELECT id FROM platform_connections WHERE organization_id=? AND project_id=? AND provider=? AND integration_id=?').get(...this.args(),AD_CONNECTION[this.provider],account) as {id:string}|undefined)?.id||`adconn_${randomUUID()}`;}
  // With an id, only that (still active) account: a plan is always started, paused and read on its own account.
  protected async credentials(id?:string){const connection=await this.connection(id);if(!connection)throw new MarketingStoreError(id?'Planın reklam hesabı artık bağlı değil. Kampanyayı sağlayıcının kendi ekranından kontrol edin.':'Önce reklam hesabını bağlayın.',409);const credentials=decryptCredentials<AdCredentials>(connection.encrypted_credentials,this.key,...this.args(),connection.id);
    if(this.provider==='google'&&!credentials.currency)throw new MarketingStoreError('Önce Google Ads hesabını doğrulayın.',409);return {connection,credentials};}
  // Google tokens expire within an hour; a refreshed token is stored encrypted again before use.
  protected async token(connection:{id:string},credentials:AdCredentials){
    // Apple: a one-hour token from the stored API user, for each request; it is never stored.
    if(this.provider==='apple_search'){if(!credentials.apple)throw new MarketingStoreError('Apple Search Ads API bilgileri eksik. Hesabı yeniden bağlayın.',409);try{return await appleSearchToken(this.http,credentials.apple);}catch{throw new MarketingStoreError('Apple Search Ads erişimi alınamadı. API kullanıcısını ve anahtarı kontrol edin.',409);}}
    if(this.provider!=='google')return credentials.accessToken;
    let fresh:StoredCredentials;try{fresh=await this.refreshGoogle(credentials as unknown as StoredCredentials);}catch{throw new MarketingStoreError('Google Ads erişimi yenilenemedi. Hesabı yeniden bağlayın.',409);}
    if(fresh.accessToken!==credentials.accessToken){const next={...credentials,accessToken:fresh.accessToken,refreshToken:fresh.refreshToken||credentials.refreshToken,expiresAt:fresh.expiresAt};
      await this.db.prepare('UPDATE platform_connections SET encrypted_credentials=?,updated_at=? WHERE id=?').run(encryptCredentials(next,this.key,...this.args(),connection.id),new Date().toISOString(),connection.id);}
    return fresh.accessToken;
  }
  protected client(credentials:AdCredentials,token:string){return this.provider==='google'?new GoogleAdsClient(this.http,credentials.adAccountId,token):this.provider==='tiktok'?new TikTokAdsClient(this.http,credentials.adAccountId,token):this.provider==='apple_search'?new AppleSearchAdsClient(this.http,credentials.adAccountId,token):new LinkedInAdsClient(this.http,credentials.adAccountId,token);}
  // Each provider's words for running and paused.
  private statusWord(running:boolean){return this.provider==='google'?(running?'ENABLED':'PAUSED'):this.provider==='tiktok'?(running?'ENABLE':'DISABLE'):this.provider==='apple_search'?(running?'ENABLED':'PAUSED'):(running?'ACTIVE':'PAUSED');}
  protected providerPlan(row:Plan):ProviderPlan{return {id:row.id,name:row.name,objective:row.objective,daily_budget_minor:row.daily_budget_minor,currency:row.currency,start_date:row.start_date,end_date:row.end_date,countries_json:row.countries_json,link_url:row.link_url,provider_campaign_id:row.provider_campaign_id,provider_adset_id:row.provider_adset_id,app_json:row.app_json};}
  protected async policy(){return await this.db.prepare('SELECT * FROM platform_ad_policies WHERE organization_id=? AND project_id=? AND provider=?').get(...this.args(),this.provider) as {connection_id:string;currency:string;daily_cap_minor:number;monthly_cap_minor:number;revision:number;updated_at:string}|undefined;}
  // Connects the project's own ad account: the token is checked against the account and stored encrypted.
  async connect(raw:Record<string,unknown>){
    await this.authorize('manage');
    if(this.provider!=='meta')return this.connectProvider(raw);
    const account=typeof raw.adAccountId==='string'?raw.adAccountId.trim().replace(/^(\d)/,'act_$1'):'',token=typeof raw.accessToken==='string'?raw.accessToken.trim():'';
    if(!/^act_\d{1,20}$/.test(account))throw new MarketingStoreError('Reklam hesabı kimliği act_123… biçiminde olmalı.');
    if(!token||token.length>4096||/[\s\x00]/.test(token))throw new MarketingStoreError('Geçerli bir erişim anahtarı girin.');
    let info:Record<string,unknown>;try{info=await this.graph('GET',account,token,{fields:'name,currency,account_status,timezone_name'});}catch{throw new MarketingStoreError('Meta reklam hesabına erişilemedi. Hesap kimliğini, anahtarın ads_read/ads_management iznini ve hesaptaki rolünüzü kontrol edin.',502);}
    const currency=typeof info.currency==='string'&&/^[A-Z]{3}$/.test(info.currency)?info.currency:null;if(!currency)throw new MarketingStoreError('Meta reklam hesabının para birimi okunamadı.',502);
    return await this.db.transaction(async ()=>{
      await this.authorize('manage');const now=new Date().toISOString(),old=await this.connection(),id=await this.rowId(account);
      const credentials:AdCredentials={accessToken:token,refreshToken:'',adAccountId:account,currency,name:typeof info.name==='string'?info.name.slice(0,120):account,status:Number.isSafeInteger(info.account_status)?info.account_status as number:null,timezone:typeof info.timezone_name==='string'?info.timezone_name.slice(0,60):null,checkedAt:now};
      if(old?.id!==id){if(old)await this.db.prepare('UPDATE platform_connections SET active=0,updated_at=? WHERE id=?').run(now,old.id);await endAdPermission(this.db,this.scope,this.provider,id,now);}
      await this.db.prepare("INSERT INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES(?,?,?,'meta_ads',?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET account_name=excluded.account_name,encrypted_credentials=excluded.encrypted_credentials,active=1,updated_at=excluded.updated_at").run(id,...this.args(),account,credentials.name,encryptCredentials(credentials,this.key,...this.args(),id),now);
      const policy=await this.policy();if(policy&&policy.currency!==currency)await this.db.prepare('DELETE FROM platform_ad_policies WHERE organization_id=? AND project_id=? AND provider=?').run(...this.args(),this.provider);
      await this.audit('ads.account.connect');return await this.read();
    });
  }
  // LinkedIn: ad account id and a token with rw_ads. Google: the account is connected through Google sign-in (adwords
  // scope); this step reads its name and currency with the server's developer token.
  private async connectProvider(raw:Record<string,unknown>){
    const now=new Date().toISOString();let id:string,accountId:string,token:string,refresh='',google:{googleOAuth?:boolean;expiresAt?:number}={};
    let apple:AppleSearchCredentials|undefined;
    if(this.provider==='apple_search'){
      // The org id and the API user's client id, team id, key id and private key; the token is taken per request.
      accountId=typeof raw.adAccountId==='string'&&/^\d{1,20}$/.test(raw.adAccountId.trim())?raw.adAccountId.trim():'';if(!accountId)throw new MarketingStoreError('Apple Search Ads kuruluş kimliği (orgId) yalnız rakamlardan oluşmalı.');
      apple=normalizeAppleSearch(raw);try{token=await appleSearchToken(this.http,apple);}catch{throw new MarketingStoreError('Apple Search Ads erişimi alınamadı. API kullanıcısını, anahtarı ve kimlikleri kontrol edin.',502);}
      id=await this.rowId(accountId);
    }else if(this.provider==='tiktok'){
      accountId=tiktokAdvertiserId(raw.adAccountId)||'';token=typeof raw.accessToken==='string'?raw.accessToken.trim():'';
      if(!accountId)throw new MarketingStoreError('TikTok reklam hesabı (advertiser) kimliği yalnız rakamlardan oluşmalı.');
      if(!token||token.length>4096||/[\s\x00]/.test(token))throw new MarketingStoreError('Geçerli bir erişim anahtarı girin.');
      id=await this.rowId(accountId);
    }else if(this.provider==='linkedin'){
      accountId=linkedInAccountId(raw.adAccountId)||'';token=typeof raw.accessToken==='string'?raw.accessToken.trim():'';
      if(!accountId)throw new MarketingStoreError('LinkedIn reklam hesabı kimliği yalnız rakamlardan oluşmalı.');
      if(!token||token.length>4096||/[\s\x00]/.test(token))throw new MarketingStoreError('Geçerli bir erişim anahtarı girin.');
      id=await this.rowId(accountId);
    }else{
      if(!googleAdsConfigured())throw new MarketingStoreError('Google Ads geliştirici anahtarı bu sunucuda yapılandırılmamış.',503);
      const connection=await this.connection();if(!connection)throw new MarketingStoreError('Önce Google ile oturum açarak Google Ads hesabını bağlayın.',409);
      const stored=decryptCredentials<AdCredentials>(connection.encrypted_credentials,this.key,...this.args(),connection.id);
      id=connection.id;accountId=googleCustomerId(connection.integration_id)||'';if(!accountId)throw new MarketingStoreError('Google Ads müşteri kimliği 10 haneli olmalı.');
      token=await this.token(connection,{...stored,adAccountId:accountId});const latest=decryptCredentials<AdCredentials>((await this.connection())!.encrypted_credentials,this.key,...this.args(),connection.id);refresh=latest.refreshToken;google={googleOAuth:true,expiresAt:latest.expiresAt};
    }
    let info;try{info=await this.client({adAccountId:accountId} as AdCredentials,token).account();}catch(error){if(error instanceof MarketingStoreError)throw error;throw new MarketingStoreError(this.provider==='google'?'Google Ads hesabına erişilemedi. Müşteri kimliğini, hesaptaki rolünüzü ve geliştirici anahtarının erişim düzeyini kontrol edin.':this.provider==='tiktok'?'TikTok reklam hesabına erişilemedi. Advertiser kimliğini, anahtarın reklam yönetimi iznini ve hesaptaki rolünüzü kontrol edin.':this.provider==='apple_search'?'Apple Search Ads kuruluşuna erişilemedi. orgId değerini ve API kullanıcısının rolünü kontrol edin.':'LinkedIn reklam hesabına erişilemedi. Hesap kimliğini, anahtarın rw_ads iznini ve hesaptaki rolünüzü kontrol edin.',502);}
    return await this.db.transaction(async ()=>{
      await this.authorize('manage');const old=await this.connection();
      const credentials:AdCredentials={accessToken:this.provider==='apple_search'?'':token,refreshToken:refresh,adAccountId:accountId,currency:info.currency,name:info.name,status:info.status,timezone:info.timezone,checkedAt:now,...google,...(apple?{apple}:{})};
      if(old?.id!==id){if(old)await this.db.prepare('UPDATE platform_connections SET active=0,updated_at=? WHERE id=?').run(now,old.id);await endAdPermission(this.db,this.scope,this.provider,id,now);}
      await this.db.prepare("INSERT INTO platform_connections(id,organization_id,project_id,provider,integration_id,account_name,encrypted_credentials,active,updated_at) VALUES(?,?,?,?,?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET account_name=excluded.account_name,encrypted_credentials=excluded.encrypted_credentials,active=1,updated_at=excluded.updated_at").run(id,...this.args(),AD_CONNECTION[this.provider],accountId,info.name,encryptCredentials(credentials,this.key,...this.args(),id),now);
      const policy=await this.policy();if(policy&&policy.currency!==info.currency)await this.db.prepare('DELETE FROM platform_ad_policies WHERE organization_id=? AND project_id=? AND provider=?').run(...this.args(),this.provider);
      await this.audit(`ads.${this.provider}.connect`);return await this.read();
    });
  }
  // Caps in the account currency's minor units (e.g. cents). Lowering a cap below an active plan is allowed: it blocks
  // new starts, and the team is shown which running plans exceed it.
  async setPolicy(raw:Record<string,unknown>){
    await this.authorize('manage');const {connection,credentials}=await this.credentials(),daily=raw.dailyCapMinor,monthly=raw.monthlyCapMinor;
    if(!Number.isSafeInteger(daily)||(daily as number)<1||!Number.isSafeInteger(monthly)||(monthly as number)<(daily as number))throw new MarketingStoreError('Günlük tavan pozitif, aylık tavan en az günlük tavan kadar olmalı.');
    return await this.db.transaction(async ()=>{const old=await this.policy();if(raw.expectedRevision!==(old?.revision||0))throw new MarketingStoreError('Bütçe politikası başka bir sekmede değişti. Yenileyip tekrar deneyin.',409);
      await this.db.prepare('INSERT INTO platform_ad_policies(organization_id,project_id,provider,connection_id,currency,daily_cap_minor,monthly_cap_minor,revision,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,1,?,?) ON CONFLICT(organization_id,project_id,provider) DO UPDATE SET connection_id=excluded.connection_id,currency=excluded.currency,daily_cap_minor=excluded.daily_cap_minor,monthly_cap_minor=excluded.monthly_cap_minor,revision=platform_ad_policies.revision+1,updated_by=excluded.updated_by,updated_at=excluded.updated_at').run(...this.args(),this.provider,connection.id,credentials.currency,daily,monthly,this.scope.subject,new Date().toISOString());
      await this.audit('ads.policy');return await this.read();});
  }
  private async normalize(raw:Record<string,unknown>,connectionId:string,currency:string){
    const policy=await this.policy();if(!policy||policy.connection_id!==connectionId||policy.currency!==currency)throw new MarketingStoreError('Önce bu reklam hesabı için bütçe tavanı belirleyin.',409);
    const name=typeof raw.name==='string'?raw.name.trim():'';if(!name||name.length>100||/[\x00-\x1f]/.test(name))throw new MarketingStoreError('Plan adı 1–100 karakter olmalı.');
    if(!AD_OBJECTIVES.includes(raw.objective as never))throw new MarketingStoreError('Geçersiz reklam hedefi.');
    const category=raw.specialCategory===undefined?'NONE':raw.specialCategory;if(!AD_SPECIAL_CATEGORIES.includes(category as never))throw new MarketingStoreError('Geçersiz özel reklam kategorisi.');
    if(this.provider!=='meta'&&category!=='NONE')throw new MarketingStoreError('Özel reklam kategorisi yalnız Meta planlarında seçilebilir.');
    if(this.provider==='google'&&raw.objective==='OUTCOME_AWARENESS')throw new MarketingStoreError('Google Ads için site trafiği (Arama ağı) veya uygulama yükleme (App kampanyası) planları desteklenir.',409);
    if(this.provider==='linkedin'&&raw.objective==='OUTCOME_APP_PROMOTION')throw new MarketingStoreError('LinkedIn’de uygulama yükleme planı desteklenmiyor.',409);
    if(this.provider==='apple_search'&&raw.objective!=='OUTCOME_APP_PROMOTION')throw new MarketingStoreError('Apple Search Ads yalnız uygulama yükleme planı kabul eder.',409);
    let app:PlanApp|null=null;
    if(raw.objective==='OUTCOME_APP_PROMOTION'){
      // The promoted app: its store, the store's app id and address; Meta's app id for Meta, a target cost for Google.
      const value=raw.app&&typeof raw.app==='object'?raw.app as Record<string,unknown>:{},store=value.store==='apple'||value.store==='google'?value.store:null,appId=typeof value.appId==='string'?value.appId.trim():'';
      if(!store||!(store==='apple'?/^\d{5,15}$/.test(appId):/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(appId)&&appId.length<=150))throw new MarketingStoreError('Uygulama için mağaza ve mağazadaki kimliği girin (App Store: sayısal kimlik, Google Play: paket adı).');
      if(this.provider==='apple_search'&&store!=='apple')throw new MarketingStoreError('Apple Search Ads yalnız App Store uygulamasını tanıtır.',409);
      let storeUrl:URL;try{storeUrl=new URL(String(value.storeUrl));}catch{throw new MarketingStoreError('Uygulamanın mağaza adresini girin.');}
      if(storeUrl.protocol!=='https:'||storeUrl.hostname!==(store==='apple'?'apps.apple.com':'play.google.com')||storeUrl.href.length>500)throw new MarketingStoreError(store==='apple'?'Mağaza adresi apps.apple.com üzerinde olmalı.':'Mağaza adresi play.google.com üzerinde olmalı.');
      const meta=typeof value.metaApplicationId==='string'?value.metaApplicationId.trim():'';if(this.provider==='meta'&&!/^\d{5,25}$/.test(meta))throw new MarketingStoreError('Meta uygulama yükleme planı için Meta’daki uygulama kimliği (App ID) gerekli.');
      const target=value.targetCostMinor;if(this.provider==='google'&&(!Number.isSafeInteger(target)||(target as number)<1||(target as number)>Number(raw.dailyBudgetMinor)))throw new MarketingStoreError('Google App kampanyası için günlük bütçeyi aşmayan, pozitif bir yükleme başına hedef maliyet girin.');
      app={store,appId,storeUrl:storeUrl.href,...(this.provider==='meta'?{metaApplicationId:meta}:{}),...(this.provider==='google'?{targetCostMinor:target as number}:{})};
    }
    const budget=raw.dailyBudgetMinor;if(!Number.isSafeInteger(budget)||(budget as number)<1)throw new MarketingStoreError('Günlük bütçe pozitif bir tutar olmalı.');
    if((budget as number)>policy.daily_cap_minor)throw new MarketingStoreError('Günlük bütçe projenin günlük tavanını aşıyor.',409);
    const start=String(raw.startDate),end=String(raw.endDate),today=new Date().toISOString().slice(0,10);
    if(!DATE.test(start)||!DATE.test(end)||Number.isNaN(Date.parse(start))||Number.isNaN(Date.parse(end))||start<today||end<start)throw new MarketingStoreError('Bugünden başlayan geçerli bir başlangıç ve bitiş tarihi girin.');
    const length=days(start,end);if(length>AD_LIMITS.maxDays)throw new MarketingStoreError('Bir plan en fazla 31 gün sürebilir.');
    if((budget as number)*length>policy.monthly_cap_minor)throw new MarketingStoreError('Planın toplam bütçesi aylık tavanı aşıyor.',409);
    const countries=Array.isArray(raw.countries)?[...new Set(raw.countries.map(item=>String(item).trim().toUpperCase()))]:[];
    if(!countries.length||countries.length>AD_LIMITS.countries||!countries.every(item=>COUNTRY.test(item)))throw new MarketingStoreError('1–10 geçerli ülke kodu girin (ör. TR).');
    const targeting=this.targeting(raw.targeting,raw.objective,category);
    let link:URL;try{link=new URL(String(raw.destination==='lead_form'?LEAD_FORM_LINK:raw.linkUrl));}catch{throw new MarketingStoreError('Geçerli bir https hedef bağlantısı girin.');}
    if(link.protocol!=='https:'||link.username||link.password||link.href.length>1000)throw new MarketingStoreError('Geçerli bir https hedef bağlantısı girin.');
    // Click-to-WhatsApp (Meta traffic plans): the ad opens a chat with the number linked to the Facebook Page.
    let whatsapp:{pageId:string}|null=null;
    if(raw.destination==='whatsapp'){
      if(this.provider!=='meta'||raw.objective!=='OUTCOME_TRAFFIC')throw new MarketingStoreError('WhatsApp sohbetine yönlendirme yalnız Meta site trafiği planlarında seçilebilir.',409);
      const pageId=typeof raw.whatsappPageId==='string'?raw.whatsappPageId.trim():'';if(!/^\d{5,25}$/.test(pageId))throw new MarketingStoreError('WhatsApp numaranızın bağlı olduğu Facebook Sayfası kimliğini (yalnız rakam) girin.');
      if(!isWhatsAppLink(link.href))throw new MarketingStoreError('WhatsApp sohbeti için hedef bağlantı https://wa.me/… biçiminde olmalı.');
      whatsapp={pageId};
    }
    // Lead ads (Meta): an instant form on the Page instead of a destination address; the ad links to Meta's fixed fb.me.
    let leadForm:LeadFormPlan|null=null;
    if(raw.destination==='lead_form'){
      if(this.provider!=='meta'||raw.objective!=='OUTCOME_TRAFFIC')throw new MarketingStoreError('Form reklamı yalnız Meta site trafiği planlarında seçilebilir.',409);
      const value=(raw.leadForm&&typeof raw.leadForm==='object'?raw.leadForm:{}) as {pageId?:unknown;privacyUrl?:unknown;questions?:unknown};
      const pageId=typeof value.pageId==='string'?value.pageId.trim():'';if(!/^\d{5,25}$/.test(pageId))throw new MarketingStoreError('Formun açılacağı Facebook Sayfası kimliğini (yalnız rakam) girin.');
      let privacy:URL;try{privacy=new URL(String(value.privacyUrl||''));}catch{throw new MarketingStoreError('Form için gizlilik / aydınlatma metninizin https adresini girin.');}
      if(privacy.protocol!=='https:'||privacy.username||privacy.password||privacy.href.length>500)throw new MarketingStoreError('Form için gizlilik / aydınlatma metninizin https adresini girin.');
      const questions=Array.isArray(value.questions)?LEAD_QUESTIONS.filter(item=>(value.questions as unknown[]).includes(item)):[];
      if(!questions.includes('FULL_NAME')||!(questions.includes('PHONE')||questions.includes('EMAIL')))throw new MarketingStoreError('Form en az ad soyad ile telefon veya e-posta sormalı.');
      leadForm={pageId,privacyUrl:privacy.href,questions};link=new URL(LEAD_FORM_LINK);
    }
    return {name,objective:raw.objective as typeof AD_OBJECTIVES[number],special_category:category as typeof AD_SPECIAL_CATEGORIES[number],daily_budget_minor:budget as number,currency,start_date:start,end_date:end,countries_json:JSON.stringify(targeting?{countries,...targeting}:countries),link_url:link.href,connection_id:connectionId,app_json:app?JSON.stringify(app):whatsapp?JSON.stringify({whatsapp}):leadForm?JSON.stringify({leadForm}):null};
  }
  // Local targeting: a circle of 1–80 km around a point (Meta and Google Search) and an age range (Meta). Meta's special ad
  // categories do not allow narrow age or location targeting, so they keep whole countries.
  private targeting(raw:unknown,objective:unknown,category:unknown):AdTargeting|null{
    if(raw===undefined||raw===null)return null;
    const value=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as Record<string,unknown>:{},near=value.near&&typeof value.near==='object'?value.near as Record<string,unknown>:null;
    const age=(field:unknown)=>field===undefined||field===null||field===''?null:Number(field);
    const ageMin=age(value.ageMin),ageMax=age(value.ageMax);
    if(!near&&ageMin===null&&ageMax===null)return null;
    if(!(this.provider==='meta'||this.provider==='google'&&objective==='OUTCOME_TRAFFIC'))throw new MarketingStoreError('Yerel hedefleme yalnız Meta planlarında ve Google Arama (site trafiği) planlarında kullanılabilir.',409);
    if(category!=='NONE')throw new MarketingStoreError('Özel reklam kategorisindeki planlarda konum ve yaş daraltılamaz.',409);
    if(this.provider==='google'&&(ageMin!==null||ageMax!==null))throw new MarketingStoreError('Google Arama planlarında yaş aralığı seçilmez; arama, aranan kelimeye göre hedeflenir.',409);
    let point:AdTargeting['near']=null;
    if(near){const lat=Number(near.lat),lng=Number(near.lng),km=Number(near.km);
      if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)throw new MarketingStoreError('Merkez konum geçersiz. Google Haritalar bağlantısını veya “enlem, boylam” değerini girin.');
      if(!Number.isInteger(km)||km<AD_LIMITS.minRadiusKm||km>AD_LIMITS.maxRadiusKm)throw new MarketingStoreError(`Yarıçap ${AD_LIMITS.minRadiusKm}–${AD_LIMITS.maxRadiusKm} km arasında tam sayı olmalı.`);
      point={lat:Math.round(lat*1e6)/1e6,lng:Math.round(lng*1e6)/1e6,km};}
    for(const item of [ageMin,ageMax])if(item!==null&&(!Number.isInteger(item)||item<AD_LIMITS.minAge||item>AD_LIMITS.maxAge))throw new MarketingStoreError(`Yaş ${AD_LIMITS.minAge}–${AD_LIMITS.maxAge} arasında olmalı.`);
    if(ageMin!==null&&ageMax!==null&&ageMin>ageMax)throw new MarketingStoreError('En küçük yaş en büyük yaştan büyük olamaz.');
    return {near:point,ageMin,ageMax};
  }
  // Drafts are written by the team. Editing a plan clears its approval; plans already on Meta cannot be edited here.
  async savePlan(raw:Record<string,unknown>){
    await this.authorize('content.write');const {connection,credentials}=await this.credentials(),plan=await this.normalize(raw,connection.id,credentials.currency),digest=digestOf(plan);
    return await this.db.transaction(async ()=>{
      await this.authorize('content.write');const now=new Date().toISOString();
      if(raw.id===undefined){
        if((await this.db.prepare('SELECT COUNT(*) n FROM platform_ad_plans WHERE organization_id=? AND project_id=? AND provider=?').get(...this.args(),this.provider) as {n:number}).n>=AD_LIMITS.plans)throw new MarketingStoreError('Reklam planı sınırına ulaşıldı.',429);
        await this.db.prepare("INSERT INTO platform_ad_plans(id,organization_id,project_id,provider,connection_id,name,objective,special_category,daily_budget_minor,currency,start_date,end_date,countries_json,link_url,state,digest,created_by,created_at,updated_at,app_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?,?,?)").run(`adplan_${randomUUID()}`,...this.args(),this.provider,plan.connection_id,plan.name,plan.objective,plan.special_category,plan.daily_budget_minor,plan.currency,plan.start_date,plan.end_date,plan.countries_json,plan.link_url,digest,this.scope.subject,now,now,plan.app_json);
        await this.audit('ads.plan.create');return await this.read();
      }
      const row=await this.row(raw.id);if(raw.expectedRevision!==row.revision)throw new MarketingStoreError('Reklam planı başka bir sekmede değişti. Yenileyip tekrar deneyin.',409);
      if(!['draft','approved'].includes(row.state))throw new MarketingStoreError('Meta’da oluşturulmuş bir plan burada düzenlenemez.',409);
      await this.db.prepare("UPDATE platform_ad_plans SET connection_id=?,name=?,objective=?,special_category=?,daily_budget_minor=?,currency=?,start_date=?,end_date=?,countries_json=?,link_url=?,app_json=?,digest=?,state='draft',approved_by=NULL,approved_digest=NULL,approved_at=NULL,revision=revision+1,updated_at=? WHERE id=?").run(plan.connection_id,plan.name,plan.objective,plan.special_category,plan.daily_budget_minor,plan.currency,plan.start_date,plan.end_date,plan.countries_json,plan.link_url,plan.app_json,digest,now,row.id);
      await this.audit('ads.plan.update');return await this.read();
    });
  }
  // A read-only check of the connected account for the go-live panel: the account is read again with the stored access.
  // TikTok also lists its locations, which ad group setup needs. Nothing is stored or changed on the provider.
  async verify(){
    await this.authorize('manage');const {connection,credentials}=await this.credentials();
    try{
      if(this.provider==='meta'){const account=await this.graph('GET',credentials.adAccountId,credentials.accessToken,{fields:'name,currency,account_status'});if(typeof account.currency!=='string')throw new Error();return {ok:true,name:String(account.name||credentials.name),currency:account.currency};}
      const token=await this.token(connection,credentials),client=this.client(credentials,token),account=await client.account();
      if(client instanceof TikTokAdsClient){const result=await this.http({method:'GET',url:`https://business-api.tiktok.com/open_api/v1.3/tool/region/?${new URLSearchParams({advertiser_id:credentials.adAccountId,placements:JSON.stringify(['PLACEMENT_TIKTOK']),objective_type:'TRAFFIC'})}`,headers:{'Access-Token':token}});if(result.status!==200||result.payload.code!==0)throw new Error();}
      return {ok:true,name:account.name,currency:account.currency};
    }catch(error){if(error instanceof MarketingStoreError)throw error;throw new MarketingStoreError(`${PROVIDER_NAME[this.provider]} hesabı okunamadı. Erişim anahtarını, izinleri ve hesaptaki rolünüzü kontrol edin.`,502);}
  }
  // Provider access for a plan already created on the provider (ad images): the plan, its account id and a token.
  async planAccess(id:unknown){
    await this.authorize('manage');const row=await this.row(id);if(!row.provider_campaign_id)throw new MarketingStoreError('Plan reklam sağlayıcısında oluşturulmamış.',409);
    const {connection,credentials}=await this.credentials(row.connection_id);
    return {plan:{id:row.id,name:row.name,objective:row.objective,link_url:row.link_url,provider_adset_id:row.provider_adset_id,provider_campaign_id:row.provider_campaign_id,app:planApp(row),whatsapp:planMessaging(row),leadForm:(form=>form?{...form,formId:row.lead_form_id||null}:null)(planLeadForm(row)),approved:await this.approvedNow(row),currency:row.currency,daily_budget_minor:row.daily_budget_minor,start_date:row.start_date,end_date:row.end_date,countries:planGeo(row.countries_json).countries},adAccountId:credentials.adAccountId,token:this.provider==='meta'?credentials.accessToken:await this.token(connection,credentials)};
  }
  protected async row(id:unknown){const row=typeof id==='string'?await this.db.prepare('SELECT * FROM platform_ad_plans WHERE id=? AND organization_id=? AND project_id=? AND provider=?').get(id,...this.args(),this.provider) as Plan|undefined:undefined;if(!row)throw new MarketingStoreError('Reklam planı bulunamadı.',404);return row;}
  protected async approvedNow(row:Plan){return row.approved_digest===row.digest&&Boolean(row.approved_by&&await this.repo.can(row.approved_by,...this.args(),'campaign.approve'));}
  // A plan already at the provider is approved again when its approval no longer counts (the account was connected again, or
  // its approver lost the right); it stays paused there.
  async approve(raw:Record<string,unknown>){
    await this.authorize('campaign.approve');
    return await this.db.transaction(async ()=>{const row=await this.row(raw.id);if(raw.expectedRevision!==row.revision)throw new MarketingStoreError('Reklam planı başka bir sekmede değişti. Yenileyip tekrar deneyin.',409);
      if(row.state!=='draft'&&!(['created','paused'].includes(row.state)&&!await this.approvedNow(row)))throw new MarketingStoreError('Yalnız taslak planlar ve onayı artık geçerli olmayan duraklatılmış planlar onaylanabilir.',409);
      await this.db.prepare("UPDATE platform_ad_plans SET state=CASE WHEN state='draft' THEN 'approved' ELSE state END,approved_by=?,approved_digest=digest,approved_at=?,revision=revision+1,updated_at=? WHERE id=?").run(this.scope.subject,new Date().toISOString(),new Date().toISOString(),row.id);
      await this.audit('ads.plan.approve');return await this.read();});
  }
  // Planned spend of plans that are delivering or about to: daily budget × remaining days, within the current month.
  private async plannedActive(exclude?:string){
    const today=new Date().toISOString().slice(0,10),monthEnd=new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth()+1,0)).toISOString().slice(0,10);
    return (await this.db.prepare("SELECT id,daily_budget_minor,start_date,end_date FROM platform_ad_plans WHERE organization_id=? AND project_id=? AND provider=? AND state IN ('active','starting')").all(...this.args(),this.provider) as {id:string;daily_budget_minor:number;start_date:string;end_date:string}[])
      .filter(item=>item.id!==exclude).reduce((sum,item)=>{const from=item.start_date>today?item.start_date:today,to=item.end_date<monthEnd?item.end_date:monthEnd;return sum+(to>=from?item.daily_budget_minor*days(from,to):0);},0);
  }
  // Creates the campaign and its ad set on Meta, both PAUSED. Creatives are added by the team in Ads Manager.
  async create(raw:Record<string,unknown>){
    await this.authorize('manage');const row=await this.row(raw.id);if(row.state!=='approved'||!await this.approvedNow(row))throw new MarketingStoreError('Plan onaylı ve onaydan sonra değişmemiş olmalı.',409);
    const {connection,credentials}=await this.credentials();if(connection.id!==row.connection_id)throw new MarketingStoreError('Plan başka bir reklam hesabına ait.',409);
    await this.normalize({name:row.name,objective:row.objective,specialCategory:row.special_category,dailyBudgetMinor:row.daily_budget_minor,startDate:row.start_date,endDate:row.end_date,countries:planGeo(row.countries_json).countries,targeting:planGeo(row.countries_json).targeting,linkUrl:row.link_url,...(planApp(row)?{app:planApp(row)}:{}),...(planMessaging(row)?{destination:'whatsapp',whatsappPageId:planMessaging(row)!.pageId}:{})},connection.id,credentials.currency);
    // Claim the plan before any provider call: a second click or tab cannot create a second campaign.
    const claimed=await this.db.transaction(async ()=>{await this.authorize('manage');const current=await this.row(row.id);if(current.state!=='approved'||!await this.approvedNow(current)||current.digest!==row.digest)return 0;
      return (await this.db.prepare("UPDATE platform_ad_plans SET state='creating',updated_at=? WHERE id=? AND state='approved'").run(new Date().toISOString(),row.id)).changes;});
    if(!claimed)throw new MarketingStoreError('Plan şu anda oluşturuluyor veya onaydan sonra değişti. Sayfayı yenileyin.',409);
    if(this.provider!=='meta'){
      const token=await this.token(connection,credentials);let campaignId:string|null=null,groupId:string|null=null,error:string|null=null;
      try{const client=this.client(credentials,token),result=client instanceof GoogleAdsClient||client instanceof TikTokAdsClient||client instanceof AppleSearchAdsClient?await client.create(this.providerPlan(row),adMinorUnit(row.currency)):await (client as LinkedInAdsClient).create(this.providerPlan(row),adMinorUnit(row.currency),(await this.repo.workspace(this.scope.subject,...this.args()))?.project.language==='en'?'en':'tr');
        campaignId=result.campaignId;groupId=result.groupId;error=result.partial;}
      catch(reason){error=reason instanceof MarketingStoreError?reason.message:`${PROVIDER_NAME[this.provider]} üzerinde kampanya oluşturulamadı.`;}
      return await this.db.transaction(async ()=>{const now=new Date().toISOString();
        await this.db.prepare("UPDATE platform_ad_plans SET state=?,provider_campaign_id=?,provider_adset_id=?,last_error=?,revision=revision+1,updated_at=? WHERE id=? AND state='creating'").run(error?'failed':'created',campaignId,groupId,error,now,row.id);
        await this.audit(error?'ads.plan.create_failed':'ads.plan.created');return await this.read();});
    }
    const {countries,targeting}=planGeo(row.countries_json),special=row.special_category==='NONE'?[]:[row.special_category],app=planApp(row),whatsapp=planMessaging(row),leadForm=planLeadForm(row);
    // A local plan reaches the circle around its point; the age range narrows either.
    const geo=targeting?.near?{custom_locations:[{latitude:targeting.near.lat,longitude:targeting.near.lng,radius:targeting.near.km,distance_unit:'kilometer'}]}:{countries};
    let campaignId='',adsetId='',error:string|null=null,formId=row.lead_form_id||'';
    // Lead ads: the instant form is made on the Page first (with the Page's own token, which the account's access can read
    // when its user advertises on the Page); a retry after a failure reuses the form already made.
    if(leadForm&&!formId)try{
      const page=await this.graph('GET',leadForm.pageId,credentials.accessToken,{fields:'access_token'}),pageToken=typeof page.access_token==='string'?page.access_token:'';if(!pageToken)throw new Error('no page token');
      const site=realWebsite((await this.repo.workspace(this.scope.subject,...this.args()))?.project.website),english=(await this.repo.workspace(this.scope.subject,...this.args()))?.project.language==='en';
      const form=await this.graph('POST',`${leadForm.pageId}/leadgen_forms`,pageToken,{name:`${row.name} · Form`.slice(0,100),questions:JSON.stringify(leadForm.questions.map(type=>({type}))),
        privacy_policy:JSON.stringify({url:leadForm.privacyUrl,link_text:english?'Privacy notice':'Aydınlatma metni'}),block_display_for_non_targeted_viewer:'true',...(site?{follow_up_action_url:site}:{})});
      formId=typeof form.id==='string'&&/^\d{1,25}$/.test(form.id)?form.id:'';if(!formId)throw new Error('no form');
      await this.db.prepare('UPDATE platform_ad_plans SET lead_form_id=? WHERE id=?').run(formId,row.id);
    }catch{error='Meta’da form oluşturulamadı. Sayfa kimliğini, erişim anahtarının sayfa izinlerini (pages_manage_ads, leads_retrieval) ve sayfadaki reklamveren rolünü kontrol edin.';}
    if(!error)try{
      const campaign=await this.graph('POST',`${credentials.adAccountId}/campaigns`,credentials.accessToken,{name:row.name,objective:whatsapp?'OUTCOME_ENGAGEMENT':leadForm?'OUTCOME_LEADS':row.objective,status:'PAUSED',special_ad_categories:JSON.stringify(special),...(special.length?{special_ad_category_country:JSON.stringify(countries)}:{}),is_adset_budget_sharing_enabled:'false'});
      campaignId=typeof campaign.id==='string'&&/^\d{1,25}$/.test(campaign.id)?campaign.id:'';if(!campaignId)throw new Error('no campaign');
      const adset=await this.graph('POST',`${credentials.adAccountId}/adsets`,credentials.accessToken,{name:`${row.name} · Ad set`,campaign_id:campaignId,daily_budget:String(row.daily_budget_minor),billing_event:'IMPRESSIONS',optimization_goal:whatsapp?'CONVERSATIONS':leadForm?'LEAD_GENERATION':row.objective==='OUTCOME_TRAFFIC'?'LINK_CLICKS':row.objective==='OUTCOME_APP_PROMOTION'?'APP_INSTALLS':'REACH',bid_strategy:'LOWEST_COST_WITHOUT_CAP',...(row.objective==='OUTCOME_TRAFFIC'?{destination_type:whatsapp?'WHATSAPP':leadForm?'ON_AD':'WEBSITE'}:{}),
        // Click-to-WhatsApp: an engagement campaign that optimises for started conversations (Meta: OUTCOME_ENGAGEMENT +
        // CONVERSATIONS, destination WHATSAPP), promoting the Page linked to the WhatsApp number. Stored here as a traffic plan.
        ...(whatsapp?{promoted_object:JSON.stringify({page_id:whatsapp.pageId})}:{}),
        // Lead ads: OUTCOME_LEADS + LEAD_GENERATION, the form opens on Meta (ON_AD), promoting the Page that owns the form.
        ...(leadForm?{promoted_object:JSON.stringify({page_id:leadForm.pageId})}:{}),
        // App installs: the promoted app (Meta's app id and its store address).
        ...(row.objective==='OUTCOME_APP_PROMOTION'&&app?.metaApplicationId?{promoted_object:JSON.stringify({application_id:app.metaApplicationId,object_store_url:app.storeUrl})}:{}),
        start_time:`${row.start_date}T00:00:00+0000`,end_time:`${row.end_date}T23:59:59+0000`,targeting:JSON.stringify({geo_locations:geo,age_min:targeting?.ageMin??18,age_max:targeting?.ageMax??65}),status:'PAUSED'});
      adsetId=typeof adset.id==='string'&&/^\d{1,25}$/.test(adset.id)?adset.id:'';if(!adsetId)throw new Error('no ad set');
    }catch{error=campaignId?'Kampanya oluşturuldu ancak reklam seti oluşturulamadı; kampanya Meta’da duraklatılmış duruyor.':'Meta’da kampanya oluşturulamadı.';}
    return await this.db.transaction(async ()=>{const now=new Date().toISOString();
      await this.db.prepare("UPDATE platform_ad_plans SET state=?,provider_campaign_id=?,provider_adset_id=?,last_error=?,revision=revision+1,updated_at=? WHERE id=? AND state='creating'").run(error?'failed':'created',campaignId||null,adsetId||null,error,now,row.id);
      await this.audit(error?'ads.plan.create_failed':'ads.plan.created');return await this.read();});
  }
  // Starting delivery: explicit acknowledgement, the server switch, an unchanged approval and the monthly cap.
  async start(raw:Record<string,unknown>){
    await this.authorize('manage');const row=await this.row(raw.id);
    if(raw.acknowledged!==true)throw new MarketingStoreError('Harcamayı başlatmak için açık onay gerekli.');
    if(!adsLaunchEnabled())throw new MarketingStoreError('Reklam yayınını başlatma bu sunucuda kapalı.',409);
    if(!['created','paused'].includes(row.state)||!row.provider_campaign_id||!row.provider_adset_id||!await this.approvedNow(row))throw new MarketingStoreError('Plan reklam sağlayıcısında duraklatılmış olarak oluşturulmuş ve onayı geçerli olmalı.',409);
    const {connection,credentials}=await this.credentials(row.connection_id),policy=await this.policy();
    if(!policy||policy.connection_id!==row.connection_id||policy.currency!==row.currency||row.daily_budget_minor>policy.daily_cap_minor)throw new MarketingStoreError('Plan, güncel bütçe tavanının dışında.',409);
    const today=new Date().toISOString().slice(0,10);if(row.end_date<today)throw new MarketingStoreError('Planın bitiş tarihi geçti.',409);
    const monthEnd=new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth()+1,0)).toISOString().slice(0,10),from=row.start_date>today?row.start_date:today,to=row.end_date<monthEnd?row.end_date:monthEnd,own=to>=from?row.daily_budget_minor*days(from,to):0;
    // The cap is checked again and the plan claimed in one transaction, so two starts can never pass the cap together.
    const claimed=await this.db.transaction(async ()=>{await this.authorize('manage');const current=await this.row(row.id);
      if(!['created','paused'].includes(current.state)||!await this.approvedNow(current))return 'state';
      if(await this.plannedActive(row.id)+own>policy.monthly_cap_minor)return 'cap';
      return (await this.db.prepare("UPDATE platform_ad_plans SET state='starting',updated_at=? WHERE id=? AND state IN ('created','paused')").run(new Date().toISOString(),row.id)).changes?'ok':'state';});
    if(claimed==='cap')throw new MarketingStoreError('Çalışan planlarla birlikte bu ayın planlanan harcaması aylık tavanı aşıyor.',409);
    if(claimed!=='ok')throw new MarketingStoreError('Plan şu anda başlatılıyor veya durumu değişti. Sayfayı yenileyin.',409);
    let error:string|null=null;
    if(this.provider!=='meta'){
      const token=await this.token(connection,credentials),client=this.client(credentials,token);
      try{await client.status(this.providerPlan(row),this.statusWord(true) as never);}catch{error=`${PROVIDER_NAME[this.provider]} yayını başlatmayı reddetti; plan duraklatılmış kabul edildi. Hesapta reklam içeriğini ve ödeme yöntemini kontrol edin.`;}
      if(error){try{await client.status(this.providerPlan(row),this.statusWord(false) as never);}catch{/* the pause is retried by the team from the plan */}}
    }else{
    try{await this.graph('POST',row.provider_adset_id,credentials.accessToken,{status:'ACTIVE'});await this.graph('POST',row.provider_campaign_id,credentials.accessToken,{status:'ACTIVE'});}catch{error='Meta yayını başlatmayı reddetti; plan duraklatılmış kabul edildi. Reklam hesabında kreatif ve ödeme yöntemini kontrol edin.';}
    if(error){try{await this.graph('POST',row.provider_campaign_id,credentials.accessToken,{status:'PAUSED'});}catch{/* the pause is retried by the team from the plan */}}
    }
    return await this.db.transaction(async ()=>{const now=new Date().toISOString();await this.db.prepare("UPDATE platform_ad_plans SET state=?,last_error=?,revision=revision+1,updated_at=? WHERE id=? AND state='starting'").run(error?'paused':'active',error,now,row.id);await this.audit(error?'ads.plan.start_failed':'ads.plan.start');return await this.read();});
  }
  // A claim left by an interrupted request is settled after 10 minutes. An interrupted start is treated as running, so
  // the pause button is shown; an interrupted create may have left a paused campaign at the provider.
  private async settleStale(){
    const before=new Date(Date.now()-600000).toISOString(),now=new Date().toISOString();
    await this.db.prepare("UPDATE platform_ad_plans SET state='failed',last_error=?,revision=revision+1,updated_at=? WHERE organization_id=? AND project_id=? AND provider=? AND state='creating' AND updated_at<?").run('Oluşturma yarıda kaldı; sağlayıcıda duraklatılmış bir kampanya oluşmuş olabilir. Hesabınızı kontrol edin.',now,...this.args(),this.provider,before);
    await this.db.prepare("UPDATE platform_ad_plans SET state='active',last_error=?,revision=revision+1,updated_at=? WHERE organization_id=? AND project_id=? AND provider=? AND state='starting' AND updated_at<?").run('Başlatma yarıda kaldı; kampanya yayında olabilir. Gerekirse duraklatın ve sağlayıcıda kontrol edin.',now,...this.args(),this.provider,before);
  }
  // Pausing never needs the switch or approval: stopping spend is always allowed to every writer.
  async pause(raw:Record<string,unknown>){
    await this.authorize('content.write');const row=await this.row(raw.id);if(!row.provider_campaign_id)throw new MarketingStoreError('Plan reklam sağlayıcısında oluşturulmamış.',409);
    if(row.state==='starting')throw new MarketingStoreError('Plan şu anda başlatılıyor; birkaç saniye sonra tekrar duraklatın.',409);
    const {connection,credentials}=await this.credentials(row.connection_id);let error:string|null=null;
    if(this.provider!=='meta'){try{await this.client(credentials,await this.token(connection,credentials)).status(this.providerPlan(row),this.statusWord(false) as never);}catch{error=`${PROVIDER_NAME[this.provider]} duraklatma isteğini doğrulamadı. Hesabınızdan kampanyanın durumunu kontrol edin.`;}}
    else try{await this.graph('POST',row.provider_campaign_id,credentials.accessToken,{status:'PAUSED'});}catch{error='Meta duraklatma isteğini doğrulamadı. Ads Manager’dan kampanyanın durumunu kontrol edin.';}
    return await this.db.transaction(async ()=>{const now=new Date().toISOString();await this.db.prepare('UPDATE platform_ad_plans SET state=CASE WHEN ? IS NULL THEN \'paused\' ELSE state END,last_error=?,revision=revision+1,updated_at=? WHERE id=?').run(error,error,now,row.id);await this.audit(error?'ads.plan.pause_failed':'ads.plan.pause');return await this.read();});
  }
  // Spend as Meta reports it for the campaign's lifetime; no estimate is made when Meta returns nothing.
  async refreshSpend(raw:Record<string,unknown>){
    await this.authorize('read');const row=await this.row(raw.id);if(!row.provider_campaign_id)throw new MarketingStoreError('Plan reklam sağlayıcısında oluşturulmamış.',409);
    const {connection,credentials}=await this.credentials(row.connection_id);let spend:number|null=null,impressions:number|null=null,clicks:number|null=null;
    if(this.provider!=='meta'){
      try{const result=await this.client(credentials,await this.token(connection,credentials)).spend(this.providerPlan(row),adMinorUnit(row.currency));spend=result.spendMinor;impressions=result.impressions;clicks=result.clicks;}
      catch(reason){if(reason instanceof MarketingStoreError)throw reason;throw new MarketingStoreError(`${PROVIDER_NAME[this.provider]} harcama verisi şu anda alınamadı.`,502);}
      return await this.db.transaction(async ()=>{await this.db.prepare('UPDATE platform_ad_plans SET spend_minor=?,impressions=?,clicks=?,spend_checked_at=?,updated_at=? WHERE id=?').run(spend,impressions,clicks,new Date().toISOString(),new Date().toISOString(),row.id);return await this.read();});
    }
    const count=(value:unknown)=>typeof value==='string'&&/^\d{1,15}$/.test(value)?Number(value):null;
    try{const insights=await this.graph('GET',`${row.provider_campaign_id}/insights`,credentials.accessToken,{fields:'spend,impressions,clicks',date_preset:'maximum'}),first=(insights.data as Record<string,unknown>[]|undefined)?.[0];
      if(first&&typeof first.spend==='string'&&/^\d+(\.\d+)?$/.test(first.spend)){spend=Math.round(Number(first.spend)*adMinorUnit(row.currency));impressions=count(first.impressions);clicks=count(first.clicks);}
      else if(Array.isArray(insights.data)&&!insights.data.length){spend=0;impressions=0;clicks=0;}}catch{throw new MarketingStoreError('Meta harcama verisi şu anda alınamadı.',502);}
    return await this.db.transaction(async ()=>{await this.db.prepare('UPDATE platform_ad_plans SET spend_minor=?,impressions=?,clicks=?,spend_checked_at=?,updated_at=? WHERE id=?').run(spend,impressions,clicks,new Date().toISOString(),new Date().toISOString(),row.id);return await this.read();});
  }
  // Spend per day as the provider reports it, for the mobile report (CPI/ROAS). Read only; nothing is estimated.
  async dailySpend(raw:{id:unknown;from:string;to:string}):Promise<{plan:{id:string;name:string;currency:string};days:{day:string;amount:number}[]}>{
    await this.authorize('read');const row=await this.row(raw.id);if(!row.provider_campaign_id)throw new MarketingStoreError('Plan reklam sağlayıcısında oluşturulmamış.',409);
    if(!DATE.test(raw.from)||!DATE.test(raw.to)||raw.from>raw.to)throw new MarketingStoreError('Harcama aralığı geçersiz.');
    const {connection,credentials}=await this.credentials(row.connection_id),unit=adMinorUnit(row.currency);let days:{day:string;spendMinor:number}[]=[];
    try{
      if(this.provider!=='meta')days=await this.client(credentials,await this.token(connection,credentials)).dailySpend(this.providerPlan(row),unit,raw.from,raw.to);
      else{const insights=await this.graph('GET',`${row.provider_campaign_id}/insights`,credentials.accessToken,{fields:'spend,date_start',time_increment:'1',time_range:JSON.stringify({since:raw.from,until:raw.to}),limit:'100'});
        days=(Array.isArray(insights.data)?insights.data as Record<string,unknown>[]:[]).flatMap(item=>typeof item.date_start==='string'&&DATE.test(item.date_start)&&typeof item.spend==='string'&&/^\d+(\.\d+)?$/.test(item.spend)?[{day:item.date_start,spendMinor:Math.round(Number(item.spend)*unit)}]:[]);}
    }catch(reason){if(reason instanceof MarketingStoreError)throw reason;throw new MarketingStoreError(`${PROVIDER_NAME[this.provider]} harcama verisi şu anda alınamadı.`,502);}
    return {plan:{id:row.id,name:row.name,currency:row.currency},days:days.filter(item=>item.day>=raw.from&&item.day<=raw.to).map(item=>({day:item.day,amount:item.spendMinor/unit}))};
  }
  async read():Promise<AdsSnapshot>{
    await this.authorize();await this.settleStale();const connection=await this.connection(),policy=await this.policy();let account:AdsSnapshot['account']=null;
    let pendingVerification=false;
    if(connection){const credentials=decryptCredentials<AdCredentials>(connection.encrypted_credentials,this.key,...this.args(),connection.id);
      if(credentials.currency)account={connectionId:connection.id,adAccountId:credentials.adAccountId,name:credentials.name,currency:credentials.currency,status:typeof credentials.status==='number'?credentials.status:null,timezone:credentials.timezone,checkedAt:credentials.checkedAt};else pendingVerification=true;}
    const rows=await this.db.prepare("SELECT * FROM platform_ad_plans WHERE organization_id=? AND project_id=? AND provider=? ORDER BY CASE state WHEN 'active' THEN 0 WHEN 'created' THEN 1 WHEN 'paused' THEN 2 WHEN 'approved' THEN 3 WHEN 'draft' THEN 4 ELSE 5 END,updated_at DESC").all(...this.args(),this.provider) as Plan[];
    return {account,policy:policy?{currency:policy.currency,dailyCapMinor:policy.daily_cap_minor,monthlyCapMinor:policy.monthly_cap_minor,revision:policy.revision,updatedAt:policy.updated_at}:null,minorUnit:adMinorUnit(account?.currency||policy?.currency||'USD'),
      plans:await mapSeries(rows, async (row):Promise<AdPlanView>=>({id:row.id,name:row.name,objective:row.objective,specialCategory:row.special_category,dailyBudgetMinor:row.daily_budget_minor,currency:row.currency,startDate:row.start_date,endDate:row.end_date,days:days(row.start_date,row.end_date),totalMinor:row.daily_budget_minor*days(row.start_date,row.end_date),
        countries:planGeo(row.countries_json).countries,targeting:planGeo(row.countries_json).targeting,linkUrl:row.link_url,app:planApp(row),whatsapp:planMessaging(row),leadForm:(form=>form?{...form,formId:row.lead_form_id||null,syncedAt:row.leads_synced_at||null}:null)(planLeadForm(row)),state:row.state,approved:await this.approvedNow(row),approvedAt:row.approved_at,providerCampaignId:row.provider_campaign_id,lastError:row.last_error,spendMinor:row.spend_minor,impressions:row.impressions,clicks:row.clicks,spendCheckedAt:row.spend_checked_at,revision:row.revision,updatedAt:row.updated_at})),
      plannedActiveMinor:await this.plannedActive(),launchEnabled:adsLaunchEnabled(),canWrite:await this.can('content.write'),canManage:await this.manager(),canApprove:await this.can('campaign.approve'),
      provider:this.provider,pendingVerification,providerReady:this.provider!=='google'||googleAdsConfigured(),apps:await this.apps(),results:await this.results()};
  }
  private async results():Promise<AdsSnapshot['results']>{
    const plans=await this.db.prepare('SELECT currency,start_date,spend_minor FROM platform_ad_plans WHERE organization_id=? AND project_id=? AND spend_minor>0').all(...this.args()) as {currency:string;start_date:string;spend_minor:number}[];
    if(!plans.length||new Set(plans.map(item=>item.currency)).size!==1)return null;
    const since=plans.map(item=>item.start_date).sort()[0],spendMinor=plans.reduce((sum,item)=>sum+item.spend_minor,0),goals=(await this.repo.workspace(this.scope.subject,...this.args()))?.project.goals||[];
    const latest=new Map<string,{value:number;observed_at:string}>();
    for(const row of await this.db.prepare('SELECT goal_id,stage_index,value,observed_at FROM platform_metric_entries WHERE organization_id=? AND project_id=? AND observed_at>=? ORDER BY observed_at DESC,id').all(...this.args(),since) as {goal_id:string;stage_index:number;value:number;observed_at:string}[]){const key=`${row.goal_id}:${row.stage_index}`;if(!latest.has(key))latest.set(key,row);}
    const list=goals.map(goal=>({id:goal.id,label:goal.label,stages:goal.stages.flatMap((label,index)=>{const row=latest.get(`${goal.id}:${index}`);return row?[{label,value:row.value,observedAt:row.observed_at,costMinor:row.value>0?Math.round(spendMinor/row.value):null}]:[];})})).filter(goal=>goal.stages.length);
    // Appointments from Ryzevo's booking page are results the team never has to type in; cancelled ones do not count.
    const page=await this.db.prepare('SELECT enabled FROM platform_booking_settings WHERE organization_id=? AND project_id=?').get(...this.args()) as {enabled:number}|undefined;
    const booked=Number((await this.db.prepare("SELECT COUNT(*) n FROM platform_bookings WHERE organization_id=? AND project_id=? AND state='booked' AND created_at>=?").get(...this.args(),since) as {n:number}).n);
    const bookings=page?.enabled||booked?{count:booked,costMinor:booked>0?Math.round(spendMinor/booked):null}:null;
    // Forms filled in Meta lead ads (ad-leads.ts); before db:upgrade adds schema 88 there is no table and no line.
    const leads=await (async()=>{try{
      const forms=Number((await this.db.prepare("SELECT COUNT(*) n FROM platform_ad_plans WHERE organization_id=? AND project_id=? AND lead_form_id IS NOT NULL").get(...this.args()) as {n:number}).n);
      const got=Number((await this.db.prepare('SELECT COUNT(*) n FROM platform_ad_leads WHERE organization_id=? AND project_id=? AND lead_at>=?').get(...this.args(),since) as {n:number}).n);
      return forms||got?{count:got,costMinor:got>0?Math.round(spendMinor/got):null}:null;}catch{return null;}})();
    return {currency:plans[0].currency,minorUnit:adMinorUnit(plans[0].currency),spendMinor,since,bookings,leads,goals:list};
  }
  private async apps(){
    try{return (await this.db.prepare('SELECT id,config_json FROM platform_mobile_apps WHERE organization_id=? AND project_id=? ORDER BY created_at').all(...this.args()) as {id:string;config_json:string}[]).map(row=>{const config=JSON.parse(row.config_json) as Record<string,unknown>;return {id:row.id,name:String(config.name||''),appleId:String(config.appleId||''),packageName:String(config.packageName||'')};});}catch{return [];}
  }
}
