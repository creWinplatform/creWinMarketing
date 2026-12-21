/**
 * POST /api/content/review
 *
 * İçeriği AI ile değerlendirir ve geliştirilmiş versiyon önerir.
 * Puanlama kriterleri: hook gücü, CTA netliği, platform uyumu, engagement potansiyeli
 *
 * Body: { content: string, platform: string, language?: 'tr' | 'en' }
 * Returns: { score: number, strengths: string[], weaknesses: string[], improved: string }
 */
import { NextRequest, NextResponse } from 'next/server';
import { LIGHT_TEXT_MODEL, TEXT_MODEL, textConfig } from '@/lib/platform/gemini-models';
import { recordLegacyAiUsage } from '@/lib/legacy-ai-usage';

// Next 14 route içindeki fetch'leri (agent modülleri dahil) veri önbelleğine alabilir → bayat login token'ı; kapat.
export const fetchCache = 'force-no-store';

const REVIEW_PROMPT = (content: string, platform: string, lang: string) => `
You are a senior social media strategist reviewing a ${platform.toUpperCase()} post for CrewinJob, a maritime recruitment platform.

PLATFORM: ${platform}
LANGUAGE: ${lang === 'tr' ? 'Turkish' : 'English'}
POST TO REVIEW:
---
${content.slice(0, 3000)}
---

Evaluate this post and respond with ONLY a valid JSON object (no markdown, no preamble):
{
  "score": <integer 1-100>,
  "grade": "<A+ | A | B | C | D>",
  "summary": "<one sentence overall assessment in ${lang === 'tr' ? 'Turkish' : 'English'}>",
  "strengths": ["<strength 1>", "<strength 2>", "<strength 3>"],
  "weaknesses": ["<weakness 1>", "<weakness 2>"],
  "hashtag_score": <integer 1-10>,
  "hook_score": <integer 1-10>,
  "cta_score": <integer 1-10>,
  "improved": "<the improved version of the post — same language, platform-optimized, ready to post>"
}

SCORING CRITERIA:
- hook_score: Does the first line stop the scroll? (10 = irresistible opener)
- cta_score: Is the call-to-action clear and actionable? (10 = very clear CTA)
- hashtag_score: Relevant, appropriate count for platform? (10 = perfect hashtag strategy)
- score: Overall 1-100 considering hook, body quality, CTA, hashtags, emojis, and platform fit

For the "improved" field:
- Keep the same language and core message
- Strengthen the opening hook
- Tighten the body (remove fluff)
- Add/improve CTA
- Optimize hashtags for ${platform}
`;

export async function POST(req: NextRequest) {
  const { content, platform, language } = await req.json() as {
    content: string;
    platform: string;
    language?: string;
  };

  if (!content?.trim()) {
    return NextResponse.json({ error: 'İçerik boş' }, { status: 400 });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: 'GEMINI_API_KEY eksik' }, { status: 500 });
  }

  const lang = language === 'en' ? 'en' : 'tr';
  const plat = platform || 'instagram';

  // Önce varsayılan model; kota/sunucu hatasında ya da model kapandıysa (404) ucuz modele geç
  const MODELS = [TEXT_MODEL, LIGHT_TEXT_MODEL];
  const RETRYABLE = new Set([404, 429, 500, 502, 503, 504]);
  let res: Response | null = null;
  for (const model of MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    res = await fetch(url, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        system_instruction: {
          parts: [{
            text: 'You are a social media strategist. Respond with ONLY valid JSON — no markdown code blocks, no preamble, no trailing text.',
          }],
        },
        contents: [{ parts: [{ text: REVIEW_PROMPT(content, plat, lang) }] }],
        // Puanlama biraz muhakeme ister; düşük sıcaklık → tutarlı puan
        generationConfig: textConfig(model, { maxOutputTokens: 2048, think: true, json: true, temperature: 0.3 }),
      }),
    }).catch(() => null);   // ağ hatası → sonraki model
    if (res && (res.ok || !RETRYABLE.has(res.status))) break;
  }

  if (!res || !res.ok) {
    const errText = await res?.text() || 'Bağlantı hatası';
    return NextResponse.json({ error: `Gemini hatası: ${errText.slice(0, 100)}` }, { status: 500 });
  }

  const data   = await res.json();
  await recordLegacyAiUsage(data, TEXT_MODEL);
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();

  if (!rawText) {
    return NextResponse.json({ error: 'Model yanıt vermedi' }, { status: 500 });
  }

  try {
    // Bazen model JSON'u markdown code block içine sarabilir
    const clean = rawText
      .replace(/^```json\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    const result = JSON.parse(clean);
    return NextResponse.json(result);
  } catch {
    // JSON parse hata → ham metni döndür
    return NextResponse.json({ error: 'JSON parse hatası', raw: rawText.slice(0, 500) }, { status: 500 });
  }
}
