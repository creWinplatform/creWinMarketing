// Üretilen blog cevabından yayına gidecek başlık ve gövde. Cevapta makalenin önünde SEO bilgisi, arkasında sosyal medya
// özeti durur; ikisi de yayınlanmaz. Yapay zekâ bölümlerin arasına "---" koyuyor: eskiden makale ilk çizgide kesiliyor,
// 7.950 harflik yazının yalnız giriş paragrafı yayına gidiyordu. Makale artık yalnız kendi son başlığında biter.
// Bölüm başlığın tamamından tanınır: "## Onaylı Eğitim Merkezleri" veya "## Sosyal Medyada Denizci Profili" makalenin kendi
// başlığıdır. Tek başına "Sosyal Medya" da makaleye ait olabilir; bölüm sayılması için istemdeki gibi büyük harfle yazılmış olmalı.
const OTHER_SECTION = /^(?:SEO )?META ?DATA$|^SOSYAL MEDYA (?:OZET|PAYLASIM|GONDERI|ICERIK|METIN|POST)\w*$|^SOCIAL MEDIA (?:SUMMARY|POSTS?|CONTENT|SNIPPETS?|COPY|CAPTIONS?)$|^ONAY YAYIN NOTU$/;
const OTHER_SECTION_SHORT = /^(?:SOSYAL MEDYA|SOCIAL MEDIA|ONAY)$/;
const TITLE_LINE = /^(?:#\s+(?:H1:\s*)?|\**H1:\s*)(.+)$/m;

// Başka bir bölümün başladığı yer. Türkçe harfler sadeleşir: JS İ/i ile I/ı'yı aynı harf saymaz.
function otherSection(text: string, from = 0): number {
  for (const { 1: heading, index = 0 } of text.matchAll(/^##(?!#)(.+)$/gm)) {
    const name = heading.replace(/\(.*\)/, '').normalize('NFD').replace(/[^\p{L} ]/gu, '').replace(/ +/g, ' ').trim();
    if (index >= from && (OTHER_SECTION.test(name.toUpperCase()) || OTHER_SECTION_SHORT.test(name))) return index;
  }
  return -1;
}

function article(content: string): string {
  const text = content.replace(/\r\n/g, '\n');
  const start = /^##\s*MAKALE.*$/im.exec(text), title = TITLE_LINE.exec(text)?.index ?? 0;
  // "## MAKALE" bazen yazılmıyor: önünde SEO bilgisi varsa makale kendi başlığından başlar.
  const body = (start ? text.slice(start.index + start[0].length) : otherSection(text.slice(0, title)) >= 0 ? text.slice(title) : text).trim();
  const end = otherSection(body, 100);
  return (end < 0 ? body : body.slice(0, end)).trim();
}

// Noktalama çıkarılır: site yazının adresini başlıktan kurar.
export function blogTitle(content: string): string {
  const line = TITLE_LINE.exec(article(content)) ?? TITLE_LINE.exec(content);
  const raw = line?.[1] ?? content.split('\n').find(l => l.trim() && !l.startsWith('#')) ?? '';
  return raw.replace(/[[\]*]/g, '').replace(/[:\-–—!?,"'`;]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'CrewinJob Blog';
}

export function blogBody(content: string): string {
  return article(content)
    .replace(TITLE_LINE, '')                                  // başlık ayrıca gönderilir
    .replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, '')    // bölüm çizgileri
    .replace(/^(#{2,4})\s*H[2-4]:\s*/gm, '$1 ')               // "## H2: Alt başlık"
    .replace(/^\*\*H([2-4]):\s*(.+?)\*\*[ \t]*$/gm, (_line, level: string, text: string) => `${'#'.repeat(Number(level))} ${text}`)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
