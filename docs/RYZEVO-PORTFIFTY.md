# Ryzevo ve PortFifty: ikisini birlikte kullanma

Ryzevo ve PortFifty iki ayrı üründür ve **her biri tek başına yeterlidir.** Bir özellik ikisinde de bulunabilir: Ryzevo'yu tek başına kullanan bir ekip firma bulur, onaylar ve onlara satış yapar; bunun için PortFifty gerekmez.

İkisini de kullanan ekipler için aralarında **isteğe bağlı** bir bağlantı vardır. Dosyayla çalışır:

- Ryzevo'dan PortFifty'ye iki dosya gider: onaylı şirketler ve kişileri.
- PortFifty'den Ryzevo'ya bir dosya gelir: firmaların orada hangi aşamada olduğu.

## İkisini birlikte kullananlar için iki kural

- **Bir firmaya aynı anda tek üründen yazılır.** PortFifty'de olan firmaya Ryzevo yazmaz; ekip firmayı geri alırsa yazabilir.
- **Firmaları Ryzevo'da arayın.** PortFifty'nin sonuç dosyasını yüklerseniz Ryzevo oradaki firmaları tanır; aynı firmayla iki üründe birden uğraşmazsınız.

## Bağlantıyı açma

İki yerde açılır. Biri kapalıysa bölüm görünmez.

1. **Sunucu:** Ryzevo sunucusunun ayarlarına şu satır eklenir ve panel yeniden başlatılır. Varsayılan kapalıdır.

   ```
   PLATFORM_PORTFIFTY_HANDOVER_ENABLED=1
   ```

2. **Proje:** onay yetkisi olan bir ekip üyesi **Kampanyalar → Satış asistanı (B2B) → Satış ayarları** altındaki **PortFifty ile birlikte kullan** bölümünü açar. Açmayan projede PortFifty hiçbir yerde görünmez. Bu ayar gelmeden önce firma aktarmış projelerde bölüm açık sayılır.

İkisinden biri sonradan kapatılırsa PortFifty'deki firmalar işaretli kalır, Ryzevo onlara yine yazmaz ve ekip onları geri alabilir.

## Firma nasıl aktarılır?

1. Ryzevo'da **Kampanyalar → Satış asistanı (B2B) → Firmalar → Onaylı** listesini açın. Listenin üstünde **PortFifty'ye aktar** bölümü vardır. Bu bölümü yalnız onay yetkisi olan ekip üyeleri görür.
2. Ülkeleri seçin. Yurt dışındaki ülkeler işaretli gelir. Türkiye ve ülkesi yazılmamış firmalar işaretsizdir.
3. **Seçilenleri aktar** düğmesine basın. Firmaların kartında "PortFifty'de" yazar.
4. **Dosyalar** başlığı altından **1. Şirketler** ve **2. Kişiler** dosyalarını indirin. Son 5 aktarımın dosyaları burada kalır.
5. PortFifty'de **İçe aktar** sayfasını açın. Önce "Şirketler", sonra "Kişiler" olarak yükleyin.
6. Kişiler dosyasında "Santral" sütunu "Evet" olan numaralar firmanın genel hattıdır. PortFifty'de o kişide **Bu numara santral veya genel hat** kutusu işaretli gelmediyse elle işaretleyin.
7. E-posta göndermeden önce ülke kuralını ekleyin. Dosyalarda izin kaydı yoktur ve PortFifty, başka bir ayar yapılmadıysa yalnız izni kayıtlı kişilere yazar. PortFifty yöneticisi **Ayarlar → Erişim → Ülke kuralları** altında o ülkeye "İzni bilinmeyenlere de gönderilebilir" kuralını ekler. O ülkenin mevzuatının buna izin verdiğini önce kontrol edin.

Yapay zekâ asistanı yalnız buna izin vermiş kişileri arar. Bu izin PortFifty'de her numara için ayrıca kaydedilir.

Aynı dosyayı ikinci kez yüklemeyin. PortFifty şirketleri ve e-postası olan kişileri tanıyıp atlar, ama yalnız telefonu olan kişileri yeniden kaydeder.

## Dosyalarda ne var?

**Şirketler:** Firma, Web sitesi, Ülke (iki harfli kod), Şehir, Sektör, Notlar, Kaynak (her satırda "Ryzevo").

Notlarda şunlar yazar: firmanın neden uygun olduğu, kendi sitesinden alıntı (adresi ve tarihiyle), sitede teklifinizle ilgili görülenler, önerilen temas rolü ve kişi bilgisinin kaynağı. PortFifty e-postaları bu notlardan yararlanarak yazar. Bu yüzden "Neden uygun" alanına firmanın okumasını istemediğiniz bir şey yazmayın.

**Kişiler:** Ad, Soyad, E-posta, Telefon, Görev, Şirket (web sitesinin adresi), Santral. Her firma için genel adresi ve telefonuyla bir satır, Hunter'ın adıyla bulduğu her kişi için de bir satır vardır.

"Santral" sütunu telefonun firmanın genel numarası olup olmadığını söyler:

- **Evet:** numarayı firma kendisi yayımlıyor (sitesinde veya haritadaki kaydında).
- **Hayır:** numara ekibin yüklediği listeden geliyor ve kime ait olduğu bilinmiyor, ya da satırda telefon yok.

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

## PortFifty'nin sonuç dosyası

PortFifty'den sonuç dosyasını indirin ve aynı bölümdeki **PortFifty sonuçlarını yükle** düğmesiyle yükleyin. Dosyayı açıp değiştirmeyin; hep en son indirdiğinizi yükleyin.

Dosyada PortFifty'deki bütün firmalar vardır: Ryzevo'dan gidenler, orada bulunanlar ve elle eklenenler. Kişi adı, e-posta veya telefon yoktur. Yüklemeyi yalnız onay yetkisi olan ekip üyeleri yapar.

### Dosyanın biçimi

UTF-8 CSV. Türkçe dosyada ayırıcı `;`, İngilizce dosyada `,` işaretidir. Sütunların sırası değişebilir, fazladan sütun olabilir.

| Türkçe başlık | İngilizce başlık | Değer |
|---|---|---|
| Web sitesi | Website | Firma bundan tanınır |
| Firma | Company | Okunmaz |
| Ülke | Country | Okunmaz |
| Kaynak | Source | Okunmaz |
| Aşama | Stage | Aşağıdaki yedi aşamadan biri |
| İlk temas | First contact | `yyyy-MM-dd` veya boş |
| Son temas | Last contact | `yyyy-MM-dd` veya boş |
| Yeniden yazılmasın | Do not contact | `Evet` / `Hayır` (`Yes` / `No`) |

Aşamalar: Yeni (New), Temas kuruldu (Contacted), Görüşüldü (Talked), Toplantı (Meeting), Teklif (Offer), Müşteri (Customer), Olumsuz (Lost).

Dosya önce baştan sona denetlenir. Eksik bir sütun, tanınmayan bir aşama veya okunamayan bir tarih varsa Ryzevo nedenini satır numarasıyla söyler ve hiçbir şeyi değiştirmez.

### Yükleyince ne olur?

| Firma | Sonuç |
|---|---|
| Ryzevo'dan aktarılmış | Kartında PortFifty'deki aşaması ve son temas tarihi görünür |
| Ryzevo'da var, satışı burada başlamamış | "PortFifty'de" olarak işaretlenir; Ryzevo ona yazmaz |
| Ryzevo'da var, satışı burada başlamış | İşaretlenmez. Özette "İki üründe de var" başlığı altında adı yazar |
| Ekibin elle geri aldığı firma | İşaretlenmez. Aynı başlık altında adı yazar |
| Ryzevo'da yok | Hatırlanır. Bir arama veya yüklediğiniz bir liste onu getirirse "PortFifty'de" görünür |

"İki üründe de var" başlığındaki firmalara iki yerden yazılabilir. Hangi üründen yazılacağına siz karar verin ve öbüründeki kaydı kapatın.

- **Yeni dosya eskisinin yerine geçer.** Aynı dosyayı yeniden yüklemek bir şeyi değiştirmez. Yeni dosyada olmayan bir firmanın dosyadan gelen işareti kalkar; Ryzevo'dan aktarılmış firma işaretli kalır.
- **Elle verilen karar dosyadan üstündür.** Geri aldığınız bir firmayı eski veya yeni hiçbir dosya yeniden işaretlemez. Firmayı listeden silerseniz bu karar da silinir; sonradan yeniden bulunursa dosyaya göre işaretlenir.
- **"Yeniden yazılmasın" kalıcıdır.** Bu firmalar Ryzevo'nun "bir daha yazılmasın" listesine de girer. Firma geri alınsa da, sonraki dosyada bu işaret olmasa da Ryzevo onlara yazmaz.

## PortFifty'deki firmada Ryzevo ne yapmaz?

- Satış e-postası hazırlamaz, onaylamaz ve göndermez.
- Temas planlamaz; firmayı satış hunisinde göstermez.
- Ryzevo'dan aktarılmış firmayı aramada yeniden önermez. Yalnız sonuç dosyasında adı geçen firma aramada çıkarsa listeye işaretli olarak, yeni firmalardan sonra eklenir.

Firmayı geri almak için karttaki **Ryzevo'ya geri al** düğmesini kullanın. PortFifty bu firmayla yazışmaya başladıysa Ryzevo bunu geri almadan önce söyler; o durumda geri almayın. Geri aldıysanız firmanın PortFifty'deki kaydını da arşivleyin.

## Sınırlar

- Bağlantı dosyayla çalışır, kendiliğinden yenilenmez. Kartlardaki aşama, yüklediğiniz son dosyanın indirildiği günü gösterir.
- Sonuç dosyası firmanın aşamasını ve temas tarihlerini getirir. Yazışmaların kendisi, toplantı saatleri ve satış tutarları gelmez; Ryzevo'nun satış raporlarına da eklenmez.
- Firma sitesinin adresinden tanınır. PortFifty'de sitesi yazılmamış firmalar eşleştirilemez; özet bunların sayısını söyler. İki üründe farklı adresle kayıtlı firma da eşleşmez.
- Bir dosyada en çok 20.000 firma olabilir ve dosya en çok 2 MB olabilir.
- "PortFifty'de" işareti ve sonuç dosyası projeye özeldir. Aynı firma başka bir Ryzevo projesinde de varsa orada işaretli görünmez.
- Reklam form kayıtları da (**Reklam → Form kayıtları → CSV indir**) PortFifty'ye "Kişiler" olarak yüklenebilir. Form şirket adını da soruyorsa o şirketin PortFifty'de önceden kayıtlı olması gerekir; yoksa satır reddedilir.

## Kodda nerede?

Yollar `crewinjob-web/` klasörüne göredir.

- `lib/platform/prospect-handover.ts`: projede açma (`connect`), aktarma, geri alma, iki dosya ve sonuç dosyasını kaydetme (`loadResults`). PortFifty'nin kabul ettiği sütun adları değişirse başlıklar buradaki `file()` içinde değiştirilir.
- `lib/platform/prospect-results.ts`: sonuç dosyasını okur ve denetler. Aşamaların adları `prospect-handover-types.ts` içindeki `RESULT_STAGES` listesindedir.
- `lib/platform/prospect-contacts.ts`: `portfiftyState` hangi firmanın PortFifty'de olduğuna karar verir. Bir firmayla iletişim kuran her yeni işlev önce `refuseHandedOver` çağırmalıdır.
- `lib/platform/country-code.ts`: elle yazılmış ülke adını iki harfli koda çevirir.
- `components/platform/ProspectHandover.tsx`: ekran. `app/api/platform/prospects/handover/route.ts`: API.
- Kayıtlar `platform_prospect_events` tablosundaki olaylardır: `handover`, `handover_undone`, `portfifty_on`, `portfifty_off` ve `portfifty_results` (son dosyanın tamamı tek olayda). Yeni tablo veya şema sürümü yoktur.
- Testler: `test/platform-prospect-handover.test.cjs`.
