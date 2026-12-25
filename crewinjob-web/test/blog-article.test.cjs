const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('./platform-loader.cjs');
const { blogBody, blogTitle } = load('../blog-article.ts');

const answer = `## SEO METADATA
- Meta Title (max 60 kar): Gemi Adamı Belgeleri

---

## MAKALE (min 1200 kelime, Türkçe)

# Gemi Adamı Olmak İçin Gereken Belgeler: Tam Rehber

Giriş paragrafı, okuyucuyu konuya hazırlar ve anahtar kelimeyi ilk yüz kelimede geçirir. Devamında bölümler gelir.

---

## H2: Temel Eğitimler

Birinci bölüm.

---

**H2: Sağlık Raporu**

İkinci bölüm.

---

## Sonuç

Son paragraf.

---

## SOSYAL MEDYA ÖZETİ
- LinkedIn post: paylaşım metni`;

// 25 December 2026: the article was cut at the first "---", so only its introduction would have been published.
test('the whole article is published, without its separators, heading marks, SEO notes or social posts', () => {
  assert.equal(blogBody(answer), ['Giriş paragrafı, okuyucuyu konuya hazırlar ve anahtar kelimeyi ilk yüz kelimede geçirir. Devamında bölümler gelir.',
    '## Temel Eğitimler', 'Birinci bölüm.', '## Sağlık Raporu', 'İkinci bölüm.', '## Sonuç', 'Son paragraf.'].join('\n\n'));
  assert.equal(blogBody(answer.replace(/\n/g, '\r\n')), blogBody(answer), 'an edited text may come with Windows line ends');
});

test('the title is the heading of the article, without the punctuation the site cannot put in an address', () => {
  assert.equal(blogTitle(answer), 'Gemi Adamı Olmak İçin Gereken Belgeler Tam Rehber');
  assert.equal(blogTitle(`# SEO BLOG YAZISI\n\n${answer}`), 'Gemi Adamı Olmak İçin Gereken Belgeler Tam Rehber');
  assert.equal(blogTitle('H1: [Life on Board]\n\nText'), 'Life on Board');
  assert.equal(blogTitle('Başlıksız bir metin\n\nDevamı'), 'Başlıksız bir metin');
  assert.equal(blogTitle(''), 'CrewinJob Blog');
});

test('without the "## MAKALE" line the SEO notes in front of the title still stay out', () => {
  assert.equal(blogBody(answer.replace(/^## MAKALE.*$/m, '')), blogBody(answer));
  assert.equal(blogTitle(answer.replace(/^## MAKALE.*$/m, '')), blogTitle(answer));
  assert.equal(blogBody('Before the title.\n\n# Life on Board\n\nFirst.'), 'Before the title.\n\n\n\nFirst.'.replace(/\n{3,}/g, '\n\n'), 'a text of the user is never cut');
});

test('only the heading of another section ends the article, not a heading of its own that starts alike', () => {
  const last = heading => blogBody(answer.replace('## Sonuç', `## ${heading}`));
  for (const heading of ['Onaylı Eğitim Merkezleri Nasıl Seçilir', 'Onay Süreci', 'Social Media Tips for Seafarers', 'Sosyal Medyada Denizci Profili', 'Sosyal Medya', 'Metadata Nedir'])
    assert.match(last(heading), new RegExp(`\\n\\n## ${heading}\\n\\nSon paragraf\\.$`), heading);
  for (const heading of ['SOSYAL MEDYA', 'Sosyal Medya Özeti:', 'sosyal medya paylaşımları', '📱 SOSYAL MEDYA İÇERİKLERİ (3 gönderi)', 'SOCIAL MEDIA SUMMARY', 'SEO METADATA', '✅ Onay & Yayın Notu'])
    assert.match(last(heading), /İkinci bölüm\.$/, heading);
});

test('a text without the section marks is published as it is', () => {
  assert.equal(blogBody('# Life on Board\n\nFirst.\n\n## Work\n\nSecond.'), 'First.\n\n## Work\n\nSecond.');
});

test('the route publishes through these functions', () => {
  const route = fs.readFileSync(path.join(__dirname, '../app/api/blog/publish/route.ts'), 'utf8');
  assert.match(route, /const title = blogTitle\(content\);/);
  assert.match(route, /mdToHtml\(blogBody\(content\)\)/);
});
