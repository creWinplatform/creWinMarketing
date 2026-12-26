import type { SearchConsoleAi, SearchConsolePageRow, SearchConsoleQuery } from './search-console-queries';
import type { SeoOpportunityPage } from './seo-operations-types';
import { realWebsite } from './site';
// Which of the project's own pages Google shows for a search, from Search Console rows only. Pure functions: the
// stored snapshot (platform_coach_seo_queries.rows_json) is written by coach-seo.ts and read through readStoredSearch.
export type StoredQuery=SearchConsoleQuery&{pages?:SeoOpportunityPage[]};
export type StoredAi={state:'ready'|'no_data'|'unavailable';clicks:number|null;impressions:number|null;pages:Omit<SeoOpportunityPage,'position'>[]};
export type StoredSearch={queries:StoredQuery[];pages:'ready'|'unavailable'|'not_fetched';ai:StoredAi|null};
export const SEARCH_LIMITS={byClicks:50,queries:250,pagesPerQuery:5,aiPages:10} as const;
// Fixed editorial rules, like the others on the screen. Position is Google's average; smaller is better.
export const SEO_PAGE_RULES={minImpressions:20,homeBelow:5,homeShare:0.5,rivalImpressions:10,rivalShare:0.25,rivalBelow:3} as const;

// Snapshots written before pages were read are a plain list of queries.
export function readStoredSearch(json:string):StoredSearch{
  const value=JSON.parse(json) as StoredQuery[]|StoredSearch;
  return Array.isArray(value)?{queries:value,pages:'not_fetched',ai:null}:value;
}
// Google orders rows by clicks, so searches where the site is seen but not clicked come last. The most clicked rows stay
// first, in Google's order; the rest of the room goes to the searches with the most impressions.
export function keepQueries(rows:SearchConsoleQuery[]):SearchConsoleQuery[]{
  return [...rows.slice(0,SEARCH_LIMITS.byClicks),...rows.slice(SEARCH_LIMITS.byClicks).sort((a,b)=>b.impressions-a.impressions)].slice(0,SEARCH_LIMITS.queries);
}

const TRACKING=/^(utm_.*|gclid|gbraid|wbraid|gad_.*|fbclid|msclkid|yclid|srsltid|mc_[ce]id)$/i;
// One page can be reported under several addresses: a "#section" link, http, www, a trailing slash or an ad tag.
export function pageAddress(raw:string):{key:string;url:string}|null{
  let url:URL;try{url=new URL(raw);}catch{return null;}
  if(!['https:','http:'].includes(url.protocol)||url.username||url.password)return null;
  url.hash='';for(const name of [...url.searchParams.keys()])if(TRACKING.test(name))url.searchParams.delete(name);
  return {key:`${url.hostname.replace(/^www\./,'')}${url.pathname.replace(/\/(index\.(html?|php))?$/i,'')}${url.search}`,url:url.toString()};
}
// Rows of the same page are added up; the average position is weighted by impressions. Most shown page first.
export function mergePages(rows:{page:string;clicks:number;impressions:number;position:number|null}[]):SeoOpportunityPage[]{
  const pages=new Map<string,SeoOpportunityPage&{most:number}>();
  for(const row of rows){
    const address=pageAddress(row.page);if(!address)continue;const known=pages.get(address.key);
    if(!known){pages.set(address.key,{url:address.url,clicks:row.clicks,impressions:row.impressions,position:row.position,most:row.impressions});continue;}
    const impressions=known.impressions+row.impressions;
    if(known.position!==null&&row.position!==null&&impressions>0)known.position=(known.position*known.impressions+row.position*row.impressions)/impressions;
    if(row.impressions>known.most){known.most=row.impressions;known.url=address.url;}
    known.clicks+=row.clicks;known.impressions=impressions;
  }
  return [...pages.values()].sort((a,b)=>b.impressions-a.impressions||a.url.localeCompare(b.url)).map(({url,clicks,impressions,position})=>({url,clicks,impressions,position}));
}
// Pages are kept only for the searches the rules can pick, so the snapshot stays small.
export function withPages(queries:SearchConsoleQuery[],rows:SearchConsolePageRow[]):StoredQuery[]{
  const groups=new Map<string,SearchConsolePageRow[]>();
  for(const row of rows){const group=groups.get(row.query);if(group)group.push(row);else groups.set(row.query,[row]);}
  return queries.map(query=>{const pages=query.impressions>=SEO_PAGE_RULES.minImpressions?mergePages(groups.get(query.query)||[]).slice(0,SEARCH_LIMITS.pagesPerQuery):[];return pages.length?{...query,pages}:query;});
}
export function storedAi(value:SearchConsoleAi):StoredAi{
  if(!value)return {state:'no_data',clicks:null,impressions:null,pages:[]};
  return {state:'ready',clicks:value.clicks,impressions:value.impressions,pages:mergePages(value.pages.map(row=>({...row,position:null}))).slice(0,SEARCH_LIMITS.aiPages).map(({url,clicks,impressions})=>({url,clicks,impressions}))};
}

const LANGUAGES=new Set('tr en de fr es it pt nl ru uk pl ro bg el ar fa he az ka zh ja ko hi id vi sv da no fi cs hu sr hr'.split(' '));
const languageCode=(value:string|undefined)=>{const code=(value||'').toLowerCase().match(/^([a-z]{2})(?:[-_][a-z]{2})?$/)?.[1];return code&&LANGUAGES.has(code)?code:'';};
const segments=(url:URL)=>url.pathname.split('/').filter(Boolean);
// The language a page address names ("/en/…" or "en.example.com"); empty when it names none.
const pageLanguage=(raw:string)=>{const url=new URL(raw);return languageCode(segments(url)[0])||languageCode(url.hostname.split('.')[0]);};
export function isHomePage(raw:string):boolean{
  const url=new URL(raw),path=segments(url);if(url.search)return false;
  if(languageCode(path[0]))path.shift();
  return !path.length||(path.length===1&&/^index\.(html?|php)$/i.test(path[0]));
}
const compact=(value:string)=>value.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/ı/g,'i').replace(/[^\p{L}\p{N}]+/gu,'');
// Someone searching for the brand should land on the home page, and several pages showing up for it is normal.
export function isBrandSearch(query:string,project:{name:string;website:string|null|undefined}):boolean{
  const site=realWebsite(project.website),label=site?new URL(site).hostname.replace(/^www\./,'').split('.').slice(0,-1).sort((a,b)=>b.length-a.length)[0]||'':'';
  const text=compact(query);if(!text)return false;
  return [compact(project.name),compact(label)].some(brand=>brand.length>=3&&(text.includes(brand)||(text.length>=4&&brand.startsWith(text)&&text.length/brand.length>=0.6)));
}
// Two pages in different languages, or a page that already ranks in the top three, are not a problem to fix.
export function pageFinding(query:StoredQuery,brand:boolean):{kind:'pages_compete'|'home_page';pages:SeoOpportunityPage[]}|null{
  const pages=query.pages||[],top=pages[0],rules=SEO_PAGE_RULES;if(!top||brand||query.impressions<rules.minImpressions)return null;
  const total=pages.reduce((sum,page)=>sum+page.impressions,0),language=pageLanguage(top.url);
  const rivals=pages.filter(page=>pageLanguage(page.url)===language&&page.impressions>=rules.rivalImpressions&&page.impressions>=total*rules.rivalShare);
  if(rivals.length>1&&rivals.every(page=>page.position!==null&&page.position>rules.rivalBelow))return {kind:'pages_compete',pages:rivals};
  if(isHomePage(top.url)&&!rivals.some(page=>page!==top)&&top.impressions>=total*rules.homeShare&&query.position>rules.homeBelow)return {kind:'home_page',pages:[top]};
  return null;
}
