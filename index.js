require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const { createClient } = require('@supabase/supabase-js');
const cron = require('node-cron');

// ─── Bağlantılar ───────────────────────────────
const bot = new TelegramBot(process.env.TELEGRAM_TOKEN, { polling: true });
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);

console.log('🤖 Bakım botu başlatıldı...');

// ─── Yardımcılar ───────────────────────────────

/** ISO hafta numarası */
function getWeekNumber(d = new Date()) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
}

/** Teknisyen kaydını chat_id ile bul veya oluştur */
async function getTechByChatId(chatId) {
  const { data } = await supabase
    .from('technicians')
    .select('*')
    .eq('telegram_chat_id', String(chatId))
    .single();
  return data;
}

/** Bu haftaki görevleri getir (belirli teknisyen için) */
async function getWeekTasks(techId, weekNum) {
  const year = new Date().getFullYear();

  // Planlanmış haftalar
  const { data: schedule } = await supabase
    .from('weekly_schedule')
    .select('task_id')
    .eq('year', year)
    .eq('week_number', weekNum);

  if (!schedule?.length) return [];

  const plannedIds = schedule.map(s => s.task_id);

  // Bu teknisyene atanmış görevler
  const { data: taskTechs } = await supabase
    .from('task_technicians')
    .select('task_id')
    .eq('technician_id', techId)
    .in('task_id', plannedIds);

  if (!taskTechs?.length) return [];

  const myTaskIds = taskTechs.map(t => t.task_id);

  // Tamamlananları bul
  const { data: completions } = await supabase
    .from('completions')
    .select('task_id')
    .eq('year', year)
    .eq('week_number', weekNum)
    .in('task_id', myTaskIds);

  const doneIds = new Set((completions || []).map(c => c.task_id));

  // Görev detaylarını getir
  const { data: tasks } = await supabase
    .from('maintenance_tasks')
    .select('id, sira_no, is_adi, locations(name), equipment(name)')
    .in('id', myTaskIds)
    .order('sira_no');

  return (tasks || []).map(t => ({ ...t, done: doneIds.has(t.id) }));
}

/** Tamamlama kaydı oluştur */
async function markComplete(taskId, techId, weekNum, photoUrl = null) {
  const year = new Date().getFullYear();
  const { error } = await supabase
    .from('completions')
    .upsert({
      task_id: taskId,
      technician_id: techId,
      year,
      week_number: weekNum,
      photo_url: photoUrl,
      completed_at: new Date().toISOString()
    }, { onConflict: 'task_id,year,week_number' });
  return !error;
}

// ─── Görev listesi mesajı ──────────────────────

function buildTaskListMessage(tasks, weekNum) {
  if (!tasks.length) return `📋 Hafta ${weekNum}: Bu hafta sana atanmış görev yok.`;

  const done = tasks.filter(t => t.done);
  const pending = tasks.filter(t => !t.done);

  let msg = `📋 *Hafta ${weekNum} — Görevlerin*\n`;
  msg += `✅ ${done.length}/${tasks.length} tamamlandı\n\n`;

  if (pending.length) {
    msg += `*Bekleyen:*\n`;
    pending.forEach(t => {
      msg += `▫️ [${t.sira_no}] ${t.is_adi}\n`;
      msg += `   📍 ${t.locations?.name || ''} › ${t.equipment?.name || ''}\n`;
    });
  }

  if (done.length) {
    msg += `\n*Tamamlanan:*\n`;
    done.forEach(t => {
      msg += `✅ [${t.sira_no}] ${t.is_adi}\n`;
    });
  }

  return msg;
}

// Inline keyboard — bekleyen görevler için onay butonları
function buildTaskKeyboard(tasks) {
  const pending = tasks.filter(t => !t.done);
  if (!pending.length) return null;

  const buttons = pending.slice(0, 10).map(t => ([{
    text: `✅ [${t.sira_no}] ${t.is_adi.slice(0, 35)}`,
    callback_data: `done_${t.id}`
  }]));

  buttons.push([{ text: '📷 Fotoğrafla tamamla', callback_data: 'photo_mode' }]);

  return { inline_keyboard: buttons };
}

// ─── Komutlar ──────────────────────────────────

// /start — kaydol
bot.onText(/\/start/, async (msg) => {
  const chatId = msg.chat.id;
  const existing = await getTechByChatId(chatId);

  if (existing) {
    bot.sendMessage(chatId, `Merhaba ${existing.name}! ✋\n/gorevler — bu haftaki görevlerin`);
    return;
  }

  // Kayıtsız kullanıcı — teknisyen listesini göster
  const { data: techs } = await supabase
    .from('technicians')
    .select('id, name')
    .eq('active', true)
    .is('telegram_chat_id', null);

  if (!techs?.length) {
    bot.sendMessage(chatId, 'Tüm teknisyenler zaten kayıtlı. Yöneticiyle iletişime geç.');
    return;
  }

  const keyboard = {
    inline_keyboard: techs.map(t => ([{ text: t.name, callback_data: `register_${t.id}` }]))
  };

  bot.sendMessage(chatId, '👋 Bakım botuna hoş geldin!\n\nKendini seç:', { reply_markup: keyboard });
});

// /gorevler — bu haftaki görevler
bot.onText(/\/gorevler/, async (msg) => {
  const chatId = msg.chat.id;
  const tech = await getTechByChatId(chatId);
  if (!tech) { bot.sendMessage(chatId, 'Önce /start ile kayıt ol.'); return; }

  const week = getWeekNumber();
  const tasks = await getWeekTasks(tech.id, week);
  const text = buildTaskListMessage(tasks, week);
  const keyboard = buildTaskKeyboard(tasks);

  bot.sendMessage(chatId, text, {
    parse_mode: 'Markdown',
    reply_markup: keyboard || undefined
  });
});

// /durum — özet
bot.onText(/\/durum/, async (msg) => {
  const chatId = msg.chat.id;
  const tech = await getTechByChatId(chatId);
  if (!tech) { bot.sendMessage(chatId, 'Önce /start ile kayıt ol.'); return; }

  const week = getWeekNumber();
  const tasks = await getWeekTasks(tech.id, week);
  const done = tasks.filter(t => t.done).length;
  const pct = tasks.length ? Math.round(done / tasks.length * 100) : 0;

  bot.sendMessage(chatId,
    `📊 Hafta ${week} durumun:\n` +
    `Toplam: ${tasks.length} görev\n` +
    `Tamamlanan: ${done} (%${pct})\n` +
    `Kalan: ${tasks.length - done}`
  );
});

// /yardim
bot.onText(/\/yardim/, (msg) => {
  bot.sendMessage(msg.chat.id,
    '📖 *Komutlar:*\n\n' +
    '/gorevler — bu haftaki görevlerin\n' +
    '/durum — tamamlanma özeti\n' +
    '/yardim — bu mesaj',
    { parse_mode: 'Markdown' }
  );
});

// ─── Callback (buton tıklamaları) ──────────────

// Fotoğraf bekleme durumu: { chatId: { taskId, techId, week } }
const photoWaiting = {};

bot.on('callback_query', async (query) => {
  const chatId = query.message.chat.id;
  const data = query.data;

  // Kayıt
  if (data.startsWith('register_')) {
    const techId = parseInt(data.split('_')[1]);
    const { error } = await supabase
      .from('technicians')
      .update({ telegram_chat_id: String(chatId) })
      .eq('id', techId);

    if (error) {
      bot.answerCallbackQuery(query.id, { text: 'Hata oluştu.' });
      return;
    }

    const { data: tech } = await supabase.from('technicians').select('name').eq('id', techId).single();
    bot.answerCallbackQuery(query.id, { text: 'Kayıt tamam!' });
    bot.sendMessage(chatId,
      `✅ Kayıt tamam, ${tech.name}!\n\n/gorevler — bu haftaki görevlerin`
    );
    return;
  }

  const tech = await getTechByChatId(chatId);
  if (!tech) { bot.answerCallbackQuery(query.id, { text: 'Kayıt gerekli.' }); return; }

  const week = getWeekNumber();

  // Görev tamamla (buton)
  if (data.startsWith('done_')) {
    const taskId = parseInt(data.split('_')[1]);
    const ok = await markComplete(taskId, tech.id, week);
    if (ok) {
      bot.answerCallbackQuery(query.id, { text: '✅ Kaydedildi!' });
      // Mesajı güncelle
      const tasks = await getWeekTasks(tech.id, week);
      const text = buildTaskListMessage(tasks, week);
      const keyboard = buildTaskKeyboard(tasks);
      bot.editMessageText(text, {
        chat_id: chatId,
        message_id: query.message.message_id,
        parse_mode: 'Markdown',
        reply_markup: keyboard || { inline_keyboard: [] }
      });
    } else {
      bot.answerCallbackQuery(query.id, { text: 'Hata! Tekrar dene.' });
    }
    return;
  }

  // Fotoğraflı tamamlama modu
  if (data === 'photo_mode') {
    const tasks = await getWeekTasks(tech.id, week);
    const pending = tasks.filter(t => !t.done);
    if (!pending.length) { bot.answerCallbackQuery(query.id, { text: 'Bekleyen görev yok.' }); return; }

    const keyboard = {
      inline_keyboard: pending.slice(0, 10).map(t => ([{
        text: `[${t.sira_no}] ${t.is_adi.slice(0, 40)}`,
        callback_data: `photo_select_${t.id}`
      }]))
    };
    bot.answerCallbackQuery(query.id);
    bot.sendMessage(chatId, '📷 Fotoğraf eklemek istediğin görevi seç:', { reply_markup: keyboard });
    return;
  }

  // Fotoğraf için görev seçildi
  if (data.startsWith('photo_select_')) {
    const taskId = parseInt(data.split('_')[2]);
    photoWaiting[chatId] = { taskId, techId: tech.id, week };
    bot.answerCallbackQuery(query.id);
    bot.sendMessage(chatId, '📷 Fotoğrafı gönder (ya da /iptal yaz):');
    return;
  }
});

// ─── Fotoğraf işleme ───────────────────────────
bot.on('photo', async (msg) => {
  const chatId = msg.chat.id;
  const waiting = photoWaiting[chatId];
  if (!waiting) return;

  delete photoWaiting[chatId];

  // En büyük fotoğrafı al
  const photo = msg.photo[msg.photo.length - 1];
  const fileId = photo.file_id;

  // Dosya URL'ini al
  try {
    const file = await bot.getFile(fileId);
    const photoUrl = `https://api.telegram.org/file/bot${process.env.TELEGRAM_TOKEN}/${file.file_path}`;

    const ok = await markComplete(waiting.taskId, waiting.techId, waiting.week, photoUrl);
    if (ok) {
      bot.sendMessage(chatId, '✅ Fotoğraf ile tamamlandı, kaydedildi!');
    } else {
      bot.sendMessage(chatId, '⚠️ Kayıt hatası, tekrar dene.');
    }
  } catch (e) {
    bot.sendMessage(chatId, '⚠️ Fotoğraf alınamadı: ' + e.message);
  }
});

// /iptal
bot.onText(/\/iptal/, (msg) => {
  delete photoWaiting[msg.chat.id];
  bot.sendMessage(msg.chat.id, 'İptal edildi.');
});

// ─── Haftalık otomatik bildirim ─────────────────
// Her Pazartesi 08:00 (Türkiye = UTC+3, yani UTC 05:00)
cron.schedule('0 5 * * 1', async () => {
  console.log('📅 Haftalık bildirim gönderiliyor...');
  const week = getWeekNumber();

  const { data: techs } = await supabase
    .from('technicians')
    .select('id, name, telegram_chat_id')
    .eq('active', true)
    .not('telegram_chat_id', 'is', null);

  for (const tech of (techs || [])) {
    const tasks = await getWeekTasks(tech.id, week);
    if (!tasks.length) continue;

    const text = buildTaskListMessage(tasks, week);
    const keyboard = buildTaskKeyboard(tasks);

    try {
      await bot.sendMessage(tech.telegram_chat_id, text, {
        parse_mode: 'Markdown',
        reply_markup: keyboard || undefined
      });
      console.log(`✅ Gönderildi: ${tech.name}`);
    } catch (e) {
      console.error(`❌ ${tech.name}: ${e.message}`);
    }
  }
});

// Hata yakalama
bot.on('polling_error', (err) => console.error('Polling hatası:', err.message));
process.on('unhandledRejection', (err) => console.error('Unhandled:', err));

console.log('✅ Bot hazır. Komutlar: /start /gorevler /durum /yardim');
