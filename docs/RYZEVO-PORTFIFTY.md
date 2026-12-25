# Ryzevo ve PortFifty: iş bölümü ve firma aktarımı

İki ayrı ürün birbirini tamamlar: **Ryzevo talebi oluşturur ve firmaları bulur, PortFifty yurt dışındaki firmalara satar.** Arada iki dosya gider: şirketler ve kişiler.

## İş bölümü

| İş | Ürün |
|---|---|
| Reklam, SEO, blog, sosyal medya ve bunların ölçümü | Ryzevo |
| Firma bulma, sitelerini inceleme, puanlama ve onay | Ryzevo |
| Türkiye'deki firmalara satış (İYS ret kontrolüyle) | Ryzevo |
| Yurt dışındaki firmalara satış: e-posta, telefon, toplantı, fırsat takibi | PortFifty |

İki kural:

- **Bir firmaya tek üründen yazılır.** Aktarılan firmaya Ryzevo yazmaz.
- **Bir iş tek üründe geliştirilir.** Örneğin firma bulma Ryzevo'da, telefonla satış PortFifty'de kalır.

## Bölümü açma

Aktarma bölümü sunucuda kapalı başlar. Ryzevo sunucusunun ayarlarına şu satır eklenip panel yeniden başlatılınca bütün standart projelerde görünür:

```
PLATFORM_PORTFIFTY_HANDOVER_ENABLED=1
```

Ayar sonradan kapatılırsa aktarılmış firmalar işaretli kalır, Ryzevo onlara yine yazmaz ve ekip onları geri alabilir.

## Firma nasıl aktarılır?

1. Ryzevo'da **Kampanyalar → Satış asistanı (B2B) → Firmalar → Onaylı** listesini açın. Listenin üstünde **PortFifty'ye aktar** bölümü vardır. Bu bölümü yalnız onay yetkisi olan ekip üyeleri görür.
2. Ülkeleri seçin. Yurt dışındaki ülkeler işaretli gelir. Türkiye ve ülkesi yazılmamış firmalar işaretsizdir.
3. **Seçilenleri aktar** düğmesine basın. Firmaların kartında "PortFifty'de" yazar.
4. **Dosyalar** başlığı altından **1. Şirketler** ve **2. Kişiler** dosyalarını indirin. Son 5 aktarımın dosyaları burada kalır.
5. PortFifty'de **İçe aktar** sayfasını açın. Önce "Şirketler", sonra "Kişiler" olarak yükleyin.
6. Aktarılan telefon firmanın genel numarasıysa PortFifty'de o kişiyi düzenleyip **Bu numara santral veya genel hat** kutusunu işaretleyin.
7. E-posta göndermeden önce ülke kuralını ekleyin. Dosyalarda izin kaydı yoktur ve PortFifty, başka bir ayar yapılmadıysa yalnız izni kayıtlı kişilere yazar. PortFifty yöneticisi **Ayarlar → Erişim → Ülke kuralları** altında o ülkeye "İzni bilinmeyenlere de gönderilebilir" kuralını ekler. O ülkenin mevzuatının buna izin verdiğini önce kontrol edin.

Yapay zekâ asistanı yalnız buna izin vermiş kişileri arar. Bu izin PortFifty'de her numara için ayrıca kaydedilir.

Aynı dosyayı ikinci kez yüklemeyin. PortFifty şirketleri ve e-postası olan kişileri tanıyıp atlar, ama yalnız telefonu olan kişileri yeniden kaydeder.

## Dosyalarda ne var?

**Şirketler:** Firma, Web sitesi, Ülke (iki harfli kod), Şehir, Sektör, Notlar.

Notlarda şunlar yazar: firmanın neden uygun olduğu, kendi sitesinden alıntı (adresi ve tarihiyle), sitede teklifinizle ilgili görülenler, önerilen temas rolü ve kişi bilgisinin kaynağı. PortFifty e-postaları bu notlardan yararlanarak yazar. Bu yüzden "Neden uygun" alanına firmanın okumasını istemediğiniz bir şey yazmayın.

**Kişiler:** Ad, Soyad, E-posta, Telefon, Görev, Şirket (web sitesinin adresi). Her firma için genel adresi ve telefonuyla bir satır, Hunter'ın adıyla bulduğu her kişi için de bir satır vardır.

Kişiler dosyasına şunlar girmez:

- tahmin edilen adresler,
- kişisel posta kutuları (Gmail gibi),
- listeden çıkan veya e-postası geri dönen adresler,
- Hunter'ın doğruluğuna %50'den az güvendiği adresler.

PortFifty e-postanın dilini firmanın ülkesine göre seçer ve yalnız ülke koduyla yazılmış numaraları arayabilir. Ülkesi eksik firmada ülkeyi aktarmadan önce karttaki **Düzenle** ile yazın.

## Hangi firmalar aktarılamaz?

- Teması Ryzevo'da başlamış veya planlanmış olanlar: e-postası onaylanmış ya da gönderilmiş, satış hunisinde ilerlemiş veya takvimde görevi olan firmalar.
- Bir daha yazılmamasını isteyenler. Bunu aktarımdan sonra isteyen firma, sonradan indirilen dosyalarda da yer almaz.
- Web sitesi olmayanlar. İki ürün de firmayı sitesinin adresinden tanır.

Bölümün altındaki "Burada kalanlar" satırı bunların sayısını gösterir.

## Aktarılan firmada Ryzevo ne yapmaz?

- Satış e-postası hazırlamaz, onaylamaz ve göndermez.
- Temas planlamaz; firmayı satış hunisinde göstermez.
- Firma aramasında onu yeniden önermez. Firma silinip elle yeniden eklense de "PortFifty'de" olarak görünür.

Firmayı geri almak için karttaki **Ryzevo'ya geri al** düğmesini kullanın. PortFifty'de yazışma başladıysa geri almayın. Geri aldıysanız firmanın PortFifty'deki kaydını da arşivleyin.

## Sınırlar

- Aktarım dosyayla yapılır. PortFifty'deki yanıtlar, toplantılar ve satışlar Ryzevo'ya geri gelmez.
- "PortFifty'de" işareti projeye özeldir. Aynı firma başka bir Ryzevo projesinde de varsa orada işaretli görünmez.
- Reklam form kayıtları da (**Reklam → Form kayıtları → CSV indir**) PortFifty'ye "Kişiler" olarak yüklenebilir. Form şirket adını da soruyorsa o şirketin PortFifty'de önceden kayıtlı olması gerekir; yoksa satır reddedilir.

## Kodda nerede?

Yollar `crewinjob-web/` klasörüne göredir.

- `lib/platform/prospect-handover.ts`: aktarma, geri alma ve iki dosya. PortFifty'nin kabul ettiği sütun adları değişirse başlıklar buradaki `file()` içinde değiştirilir.
- `lib/platform/country-code.ts`: elle yazılmış ülke adını iki harfli koda çevirir.
- `lib/platform/prospect-contacts.ts`: `handedOver` ve `refuseHandedOver`. Bir firmayla iletişim kuran her yeni işlev önce `refuseHandedOver` çağırmalıdır.
- `components/platform/ProspectHandover.tsx`: ekran. `app/api/platform/prospects/handover/route.ts`: API.
- Kayıtlar `platform_prospect_events` tablosunda `handover` ve `handover_undone` olaylarıdır. Yeni tablo veya şema sürümü yoktur.
- Testler: `test/platform-prospect-handover.test.cjs`.
