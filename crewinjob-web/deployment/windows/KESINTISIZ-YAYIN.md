# Kesintisiz yayın (Docker + IIS)

> **Canlı sunucuda kullanmayın.** ryzevo.com Docker ile değil, zamanlanmış görevle doğrudan Node üzerinde çalışıyor. Bu betik yalnız Docker kurulumları içindir. Canlı sunucuya uygun sürüm ayrıca hazırlanacak.

`docker compose up -d --build` eski konteyneri durdurup yenisini derlediği için site her yayında birkaç dakika kapanıyordu. `Publish-Ryzevo.ps1` bunu kaldırır:

1. Yeni imajı, eski konteyner çalışmaya devam ederken derler.
2. Yeni sürümü boştaki yuvada başlatır: **blue** 3033 portunda, **green** 3034 portunda çalışır. Eski konteynerin volume'larını ve ayarlarını kullanır, veri taşınmaz.
3. `http://127.0.0.1:<port>/api/health?ready=1` 200 dönene kadar bekler. 200, uygulamanın açık olduğunu ve veritabanına ulaştığını gösterir.
4. IIS sitesinin `web.config` dosyasındaki yönlendirmeyi yeni porta çevirir. Dosya tek hamlede değiştirilir; önceki hâli `%TEMP%` altında saklanır.
5. Herkese açık adresi kontrol eder. Yanıt gelmezse IIS'i eski porta geri çevirir ve yeni konteyneri durdurur.
6. Eski konteynerde süren istekler için 20 saniye bekler, sonra eski konteyneri durdurur. Konteyner silinmez, geri dönmek için hazır bekler.

Yeni sürüm hazır olmazsa IIS'e dokunulmaz ve eski sürüm yayında kalır. Betik bu durumda yeni konteynerin son log satırlarını gösterir.

## Bir kerelik hazırlık

1. **IIS yönlendirmesi.** Ryzevo sitesinin `web.config` dosyasında yönlendirme kuralı tam olarak `http://127.0.0.1:3033/{R:1}` olmalı. `deployment/windows/iis.web.config.example` dosyasındaki "Ryzevo loopback application" kuralı budur. Betik bu dosyada yalnız port numarasını değiştirir, başka bir yerine dokunmaz.
2. **Sunucudaki çağrılar.** Sunucuda `http://127.0.0.1:3033/...` adresini doğrudan çağıran bir zamanlanmış görev ya da cron varsa (örneğin `/api/platform/worker`), bundan sonra canlı port 3033 ile 3034 arasında değişecek. Bu çağrıları `https://ryzevo.com/...` adresine çevirin.
3. **Volume'lar.** Betik, şu an çalışan `crewinjob-marketing` konteynerinin volume'larını kendisi bulur. Elle bir şey yapmanız gerekmez.

## Her yayında

Repo klasöründe yeni kodu çekin (`git pull`). Gerekiyorsa önce `db:upgrade`'i her zamanki gibi çalıştırın (yedek alarak). Sonra yönetici PowerShell'de şunu çalıştırın:

```powershell
cd <repo>\crewinjob-web\deployment\windows
.\Publish-Ryzevo.ps1 -WebConfig 'C:\inetpub\ryzevo\web.config' -PublicUrl 'https://ryzevo.com'
```

`-WebConfig` için Ryzevo IIS sitesinin gerçek `web.config` yolunu verin.

**İlk çalıştırma:** canlı konteyner `crewinjob-marketing` (3033) olduğu için yeni sürüm green yuvasına (`ryzevo-green`, 3034) kurulur. IIS 3034'e çevrilir ve `crewinjob-marketing` durdurulur. Sonraki yayınlarda blue ile green yer değiştirir.

**Bundan sonra `docker compose up -d --build` kullanmayın.** Bu komut eski `crewinjob-marketing` konteynerini 3033 portunda yeniden başlatmaya çalışır; o portu blue yuvası kullanıyor olabilir.

Çıktı her adımı saatle yazar. Son satır `Done. Live: ryzevo-green on port 3034` gibi olur. Operasyon sayfasındaki **Sürüm** kartı çalışan commit'i, derleme zamanını ve "şema 89 / 89" eşleşmesini gösterir.

## Geri dönüş

Yeni sürümde sorun çıkarsa bir önceki imaja dönmek için:

```powershell
.\Publish-Ryzevo.ps1 -WebConfig 'C:\inetpub\ryzevo\web.config' -PublicUrl 'https://ryzevo.com' -SkipBuild -Image crewinjob-marketing:previous
```

Bu komut önceki imajı boştaki yuvada başlatır ve aynı adımlarla trafiği ona çevirir. Geri dönüş de kesintisizdir.

## Betik neden durur

Betik aşağıdaki durumlarda hiçbir şeyi değiştirmeden durur ve nedenini yazar:

- `web.config` dosyasında 3033 veya 3034'e giden tek bir yönlendirme bulunamazsa.
- Canlı portta çalışan bir konteyner bulunamazsa.
- Canlı konteynerin, slot dosyasında olmayan bir bağlaması (mount) varsa.
- Yeni konteynerde, canlı konteynerin sahip olduğu bir ayar adı eksikse. Örneğin sunucudaki `docker-compose.yml` elle değiştirildiyse betik eksik ayarların yalnız adlarını yazar.

Bu durumlarda site eski sürümle çalışmaya devam eder.
