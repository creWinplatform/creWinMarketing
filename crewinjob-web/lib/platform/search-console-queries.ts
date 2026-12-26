import 'server-only';
// Read-only Search Console reports for the growth coach and the SEO screens. Values are returned exactly as reported;
// nothing is estimated when the provider has no rows.
export type SearchConsoleInput={resource:string;token:string;from:string;to:string};
export type SearchConsoleQuery={query:string;clicks:number;impressions:number;position:number};
export type SearchConsoleQueryReader=(input:SearchConsoleInput)=>Promise<SearchConsoleQuery[]>;
type Row={keys?:unknown;clicks?:unknown;impressions?:unknown;position?:unknown};
const metric=(value:unknown,max=1e12)=>{if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>max)throw new Error('Invalid provider metric.');return value;};
async function report(input:SearchConsoleInput,body:Record<string,unknown>,limits:{rows:number;bytes:number;timeout:number}):Promise<Row[]>{
  if(!/^sc-domain:[a-z0-9.-]+$/i.test(input.resource)){const site=new URL(input.resource);if(!['https:','http:'].includes(site.protocol)||site.username||site.password||site.hash||site.search)throw new Error('Invalid site.');}
  const response=await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(input.resource)}/searchAnalytics/query`,{method:'POST',headers:{Authorization:`Bearer ${input.token}`,'Content-Type':'application/json'},body:JSON.stringify({startDate:input.from,endDate:input.to,type:'web',dataState:'final',...body}),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(limits.timeout)});
  if(!response.ok){await response.body?.cancel();throw new Error('Provider report unavailable.');}
  const reader=response.body?.getReader();if(!reader)throw new Error('Empty response.');
  const chunks:Uint8Array[]=[];let size=0;
  try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>limits.bytes)throw new Error('Provider response too large.');chunks.push(part.value);}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const rows=JSON.parse(Buffer.concat(chunks).toString('utf8')).rows||[];if(!Array.isArray(rows)||rows.length>limits.rows)throw new Error('Invalid provider rows.');
  return rows;
}
const key=(row:Row,index:number)=>Array.isArray(row.keys)&&typeof row.keys[index]==='string'?(row.keys[index] as string).trim():'';
// A pasted paragraph is a real search too, but not one to show or work on; such rows are left out.
const readable=(query:string)=>Boolean(query)&&query.length<=200&&!/[\x00-\x1f]/.test(query);
const DETAIL={rows:1000,bytes:2097152,timeout:10000};
// The site's searches, most clicked first (Google's order).
export const readSearchConsoleQueries:SearchConsoleQueryReader=async input=>
  (await report(input,{dimensions:['query'],rowLimit:DETAIL.rows},DETAIL)).map(row=>({query:key(row,0),clicks:metric(row.clicks),impressions:metric(row.impressions),position:metric(row.position,1000)})).filter(row=>readable(row.query));
// The same searches split by the page that was shown. Counted per page, so the rows of one search do not add up to its total.
export type SearchConsolePageRow={query:string;page:string;clicks:number;impressions:number;position:number};
export type SearchConsolePageReader=(input:SearchConsoleInput)=>Promise<SearchConsolePageRow[]>;
export const readSearchConsolePages:SearchConsolePageReader=async input=>
  (await report(input,{dimensions:['query','page'],rowLimit:DETAIL.rows*2},{...DETAIL,rows:DETAIL.rows*2})).map(row=>({query:key(row,0),page:key(row,1),clicks:metric(row.clicks),impressions:metric(row.impressions),position:metric(row.position,1000)})).filter(row=>readable(row.query)&&row.page.length<=1000);
// Google's AI answers in Search (AI Overviews and AI Mode, counted together; data starts on 18 May 2026). Google reports
// no query and no position here, only the pages that were shown.
export type SearchConsoleAi={clicks:number;impressions:number;pages:{page:string;clicks:number;impressions:number}[]}|null;
export type SearchConsoleAiReader=(input:SearchConsoleInput)=>Promise<SearchConsoleAi>;
export const readSearchConsoleAi:SearchConsoleAiReader=async input=>{
  const [totals,pages]=await Promise.all([report(input,{scope:'generativeAi'},{rows:1,bytes:65536,timeout:DETAIL.timeout}),report(input,{scope:'generativeAi',dimensions:['page'],rowLimit:DETAIL.rows},DETAIL)]);
  return totals.length?{clicks:metric(totals[0].clicks),impressions:metric(totals[0].impressions),pages:pages.map(row=>({page:key(row,0),clicks:metric(row.clicks),impressions:metric(row.impressions)})).filter(row=>row.page.length<=1000)}:null;
};
// Site totals for one date range (no dimensions): one row, or none when the property has no data.
export type SearchConsoleTotals={clicks:number;impressions:number}|null;
export type SearchConsoleTotalsReader=(input:SearchConsoleInput)=>Promise<SearchConsoleTotals>;
export const readSearchConsoleTotals:SearchConsoleTotalsReader=async input=>{
  const rows=await report(input,{},{rows:1,bytes:65536,timeout:15000});
  return rows.length?{clicks:metric(rows[0].clicks),impressions:metric(rows[0].impressions)}:null;
};
