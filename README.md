# Bakım Sistemi Telegram Botu

## Kurulum

### 1. Bağımlılıkları yükle
```bash
npm install
```

### 2. .env dosyası oluştur
```bash
cp .env.example .env
# .env dosyasını düzenleyip TELEGRAM_TOKEN'ı gir
```

### 3. Lokal test
```bash
npm start
```

### 4. Railway'e deploy
1. github.com'da yeni repo aç: `bakim-bot`
2. Bu klasörü push et
3. railway.app → New Project → Deploy from GitHub
4. Variables bölümünde .env içeriğini gir
5. Deploy!

## Komutlar
- `/start` — kaydol
- `/gorevler` — bu haftaki görevler
- `/durum` — tamamlanma özeti
- `/yardim` — yardım

## Özellikler
- Her Pazartesi 08:00'de otomatik bildirim
- Buton ile tek tıkla tamamlama
- Fotoğraflı tamamlama
- Supabase'e anlık kayıt
