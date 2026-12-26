import { useEffect } from 'react';

// The pages a company opens are in the company's language, which only the browser learns (the link's token or language is in
// the URL fragment). The server names the tab in the browser's language, and Next writes that name again while the page
// loads, so the right one is kept in place here.
export function usePageTitle(name: string) {
  useEffect(() => {
    const title = `${name} | Ryzevo`, keep = () => { if (document.title !== title) document.title = title; };
    keep();
    const watch = new MutationObserver(keep);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [name]);
}
