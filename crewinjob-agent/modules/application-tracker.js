'use strict';
// Yayınlanan ilanların başvurularını crewinjob API'sinden çeker ve kaydeder
const bot = require('./job-bot');
const { loadPosted, mutatePosted, log } = require('./auto-poster');

// Verilen ilanların başvuru sayılarını okur, değişenleri kaydeder. Okunamayan ilanın eski sayısı korunur.
// Hiçbiri okunamazsa error dolar: yoksa ekran, sunucu her ilanı reddettiğinde bile "güncellendi" diyordu.
async function refreshApplicationCounts(jobs) {
  const changed = [];
  let failed = 0, reason = '';
  for (const job of jobs) {
    let count;
    try { count = await bot.fetchIlanApplicationCount(job.ilanId); }
    catch (e) {
      failed++;
      reason = e.status === 403
        ? 'Servis hesabının bu ilanların başvurularını görme yetkisi yok.'
        : (e.apiMessage || e.message);
      continue;
    }
    if (count === job.applicationCount) continue;
    job.applicationCount     = count;
    job.applicationCheckedAt = new Date().toISOString();
    changed.push(job);
    if (count > 0) log(`[tracker] 📥 İlan #${job.ilanId} — ${count} başvuru`);
  }

  // Liste taze okunur, yalnız güncellenen ilanların sayıları yazılır (ağ çağrıları sürerken yapılan değişiklikler ezilmez)
  if (changed.length) {
    await mutatePosted(list => {
      for (const job of changed) {
        const saved = list.find(p => p.ilanId === job.ilanId);
        if (!saved) continue;
        saved.applicationCount     = job.applicationCount;
        saved.applicationCheckedAt = job.applicationCheckedAt;
      }
      return list;
    });
  }
  if (failed) log(`[tracker] ⚠️ ${failed} ilanın başvuru sayısı okunamadı — ${reason}`);
  return {
    checked: jobs.length, updated: changed.length, failed,
    error: failed && failed === jobs.length ? `Başvuru sayıları okunamadı: ${reason}` : null,
  };
}

async function trackApplications(maxCheck = 20) {
  const posted = await loadPosted();

  // Son 30 günde yayınlanan ilanları kontrol et (en yeniden başla)
  const cutoff  = new Date(Date.now() - 30 * 86400000).toISOString();
  const toCheck = posted
    .filter(p => p.ilanId && p.postedAt > cutoff)
    .sort((a, b) => new Date(b.postedAt) - new Date(a.postedAt))
    .slice(0, maxCheck);

  log(`[tracker] ${toCheck.length} ilan için başvuru sayısı kontrol ediliyor...`);

  const result = await refreshApplicationCounts(toCheck);
  log(`[tracker] Tamamlandı — ${result.updated} ilan güncellendi`);

  return {
    ...result,
    totalApplications: posted.reduce((s, p) => s + (p.applicationCount || 0), 0),
  };
}

// Başvuru sayısı job-bot.fetchIlanApplicationCount üzerinden alınır:
// IlanBasvuru/GetStatusSummary?noticeId={id} → total (context/iletisim-frontend.md "Başvuru Yönetimi").
// (Kullanılmayan ayrı .userbot-config.json okuyucusu kaldırıldı — config: agent-config.js)

module.exports = { trackApplications, refreshApplicationCounts };
