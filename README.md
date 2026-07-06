# SANDSTORM — Mobil Taktiksel Top-Down Shooter (v2)

Tarayıcıda çalışan, **dikey ekran / mobil odaklı**, gerçek zamanlı çok oyunculu CS tarzı oyun.
İstemci Netlify'da statik durur, yetkili (authoritative) oyun sunucusu Railway'de çalışır.

## Yenilikler (v2)
- **3 harita:** HARBOR (gün batımı + okyanus + palmiyeler), ALLEY (gece + sokak lambaları), COURTYARD (öğlen)
- **Fog of war:** görmediğin yer karanlık — köşe tutma / peek hissi
- **Gerçek ses dosyaları** (`client/assets/sfx/` içinde 20 WAV) + haritaya göre değişen ambiyans müziği
- **Lobi:** canlı oda listesi, oda kurma (harita / takım boyutu 1v1–5v5 / bot aç-kapa / bot zorluğu EASY-NORMAL-HARD / listede göster)
- **Odalar varsayılan ÖZEL:** sadece 4 haneli kodla girilir; Quick Match asla senin odana yabancı atmaz
- **Takım seçimi:** girişte T / CT / AUTO
- **Karakter özelleştirme:** aksesuar rengi (6), ten rengi (4), kafa (şapka/bere/kask) — telefonda kayıtlı kalır, herkes görür
- **Hazır mesajlı takım chat'i** (Rush B dahil 10 mesaj) + radyo bip sesi
- **Otomatik ateş:** sağ çubuk sadece nişan alır, düşman hattına girince silah kendisi patlar (ayarlardan kapatıp FIRE butonuna dönebilirsin) + hafif aim assist
- **Vuruş hissi:** hasar sayıları, beyaz flaş, hitmarker, öldürünce kamera zoom vuruşu + "KILL +$300", titreşim, duvar izleri, kan, ayak izleri
- Yeniden tasarlanan satın alma menüsü (silah çizimleri + istatistik barları) ve dikey HUD
- Oyun içi dil: **İngilizce**

## Klasörler
- `client/` → Netlify'a sürüklenecek statik site
- `server/` → Railway'e deploy edilecek Node.js sunucusu

## Kurulum (10 dakika)

### 1) Sunucu — Railway
1. github.com'da yeni repo aç (private olabilir), bu klasörün TAMAMINI yükle.
2. railway.app → New Project → **Deploy from GitHub repo** → repoyu seç.
3. Service ayarlarında **Root Directory = `server`** yap (kritik!).
4. Deploy bitince Settings → Networking → **Generate Domain**.
5. Verilen adresi tarayıcıda aç: `{"ok":true,...}` görüyorsan sunucu çalışıyor.

### 2) İstemci — adres + Netlify
1. `client/config.js` dosyasını aç, Railway domain'ini yaz:
   `export const SERVER_URL = "wss://SENIN-ADRESIN.up.railway.app";`
   (başında **wss://**, sonunda `/` YOK)
2. app.netlify.com → Add new site → **Deploy manually** → `client` klasörünü sürükle-bırak.
3. Çıkan linki telefonda aç. Bitti.

## Kontroller (mobil, dikey)
- **Sol çubuk:** hareket · **Sağ çubuk:** nişan (otomatik ateş açıkken silah kendisi ateş eder)
- Sağdaki butonlar: **BUY / RELOAD / SWAP / CHAT / SCORE**
- Ana menüdeki ⚙ ile ses, titreşim, auto-fire, aim assist ayarları

## Oda mantığı
- **QUICK MATCH:** sistem havuzundaki maçlara girersin (rastgele harita, 4v4, normal botlar).
- **CREATE:** kendi odan. Varsayılan **özel** — sadece kodu verdiklerin girer. "Show in room list" açarsan herkes listeden görüp katılabilir.
- **JOIN:** 4 haneli kodla arkadaşının odasına gir.

## Test
`server/` içinde sunucu açıkken: `node test_client.js` → 18 entegrasyon testi.
