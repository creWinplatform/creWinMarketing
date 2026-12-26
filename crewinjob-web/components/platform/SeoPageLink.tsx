import type { Locale } from '@/lib/platform/catalog';
import { isHomePage } from '@/lib/platform/seo-search-pages';

// A page Search Console reported, shown by its path; the full address is in the link and its title.
export default function SeoPageLink({url,lang}:{url:string;lang:Locale}){
  const address=new URL(url),raw=address.pathname+address.search;let path=raw;
  try{path=decodeURI(raw);}catch{/* A half-encoded address is shown as it is. */}
  const label=isHomePage(url)?`${lang==='tr'?'Ana sayfa':'Home page'}${path==='/'?'':` (${path})`}`:path;
  return <a href={url} target="_blank" rel="noreferrer" title={url}>{label}</a>;
}
