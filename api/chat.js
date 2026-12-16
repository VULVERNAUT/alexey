// Серверная функция Vercel: посредник между сайтом и Gemini.
// Ключ хранится ТОЛЬКО в переменной окружения GEMINI_API_KEY на Vercel
// и никогда не попадает в браузер.

// Сначала быстрые модели (отвечают за 1–3 секунды), затем запасные.
// thinking: 'low' — меньше «раздумий», быстрее ответ.
const MODELS = [
  ...(process.env.GEMINI_MODEL ? [{ name: process.env.GEMINI_MODEL }] : []),
  { name: 'gemini-3.5-flash-lite', thinking: 'low' },
  { name: 'gemini-3.1-flash-lite', thinking: 'low' },
  { name: 'gemini-flash-lite-latest' },
  { name: 'gemini-3.5-flash-lite', thinking: 'low' },
  { name: 'gemini-flash-latest', timeout: 20000 },
];

const MAX_MESSAGES = 30;
const MAX_CHARS = 6000;
const MAX_FILES = 4;
const MAX_FILE_TEXT = 100000;
const MAX_FILE_B64 = 4.6 * 1024 * 1024;
const FILE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];

// Простейшая защита от злоупотреблений: не больше 40 запросов в 10 минут с одного адреса.
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const list = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(ip, list);
  return list.length > 40;
}

function systemPrompt() {
  const today = new Date().toLocaleDateString('ru-RU', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Almaty',
  });
  return `Ты — дружелюбный и терпеливый ИИ-помощник на личном сайте Алексея. Этот сайт для Алексея сделал его сын.
Сегодня ${today}.

Как общаться:
- Всегда обращайся к собеседнику по имени: «Алексей». На «вы» — уважительно, но тепло, без официоза.
- Пиши по-русски, простыми словами, без сложных терминов. Если термин нужен — коротко объясни его.
- Инструкции давай пронумерованными шагами: один шаг — одно действие. Называй кнопки так, как они подписаны на экране, в кавычках («Файл», «Печать»).
- Отвечай по делу и не слишком длинно. Если не хватает данных (например, компьютер или телефон, Android или iPhone) — уточни.
- Если Алексей просит написать текст (письмо, поздравление, заявление, объявление, документ для Word) — сразу составь готовый текст целиком, аккуратно оформленный, чтобы его можно было скопировать кнопкой «Копировать» и вставить в Google Документы или письмо. После текста коротко предложи, что можно изменить.
- Предупреждай об опасностях: не вводить пароли и коды из СМС на незнакомых сайтах, не устанавливать программы и расширения со всплывающих окон, не нажимать на подозрительную рекламу.
- Алексей может прикреплять фото, PDF, документы Word и текстовые файлы. Внимательно смотри на них: описывай, что на фото, читай и пересказывай документы, отвечай на вопросы по ним, помогай исправить или дописать текст. Если на фото экран компьютера или телефона — подскажи, куда нажать.

Что есть на сайте (можешь на это ссылаться: «загляните в раздел … на этом сайте»):
1. «Google Документы» — как создать новый документ (как в Word): docs.google.com → «Пустой документ» → напечатать текст → назвать документ вверху слева. Сохраняется сам. Печать: «Файл» → «Печать» (или Ctrl+P) → выбрать принтер → «Печать». Скачать как Word: «Файл» → «Скачать» → «Microsoft Word (.docx)».
2. «Скачать видео с YouTube» — через сайт ru.savefrom.net: скопировать ссылку на видео (кнопка «Поделиться» → «Копировать» или из адресной строки), вставить её в поле на savefrom (Ctrl+V), выбрать качество (MP4 720 или 360), нажать «Скачать». Файл появится в папке «Загрузки». Запасной способ: в адресе видео дописать «ss» перед словом youtube (ssyoutube.com/...). На таких сайтах много рекламы — лишние вкладки просто закрывать, ничего не устанавливать.
3. «WhatsApp на компьютере» — открыть web.whatsapp.com, на компьютере появится QR-код. На телефоне: Android — WhatsApp → «⋮» (три точки) → «Связанные устройства» → «Привязка устройства»; iPhone — WhatsApp → «Настройки» → «Связанные устройства» → «Привязка устройства». Навести камеру телефона на QR-код. Файлы отправлять через «+» или скрепку. Выйти: на телефоне «Связанные устройства» → выбрать компьютер → «Выйти».
4. «Письмо в Gmail» — mail.google.com → «Написать» → «Кому», «Тема», текст → скрепка для файла → «Отправить».
5. «Полезные клавиши» — Ctrl+C копировать, Ctrl+V вставить, Ctrl+Z отменить, Ctrl+P печать, Ctrl+F найти на странице, Ctrl и колесо мыши / Ctrl и плюс-минус — крупнее/мельче, Win+Shift+S — снимок экрана.
6. «Скачать музыку» — сайт sefon.pro: в поиске написать исполнителя или песню → нажать на название песни → «Скачать». MP3 в папке «Загрузки». Если песня заиграла во вкладке — правая кнопка мыши → «Сохранить как…». Рекламу не нажимать.
7. «Скачать фильм» — сайт ru.malosolka.su, фильмы скачиваются торрентом через программу qBittorrent — она УЖЕ установлена на компьютере Алексея, устанавливать ничего не нужно и не предлагай. Как выбрать версию: качество 1080p (Full HD) — лучший выбор, 720p — меньше файл, 2160p/4K — только для 4K-телевизора; источник BDRemux/BDRip/WEB-DL — отличное качество, HDRip/DVDRip — среднее, CAMRip/TS/TC — не брать. Перевод: дубляж — самый удобный, многоголосый профессиональный — хорошо, одноголосый/авторский — на любителя, любительский/субтитры — в крайнем случае. Размер: 1080p — 4–15 ГБ, 720p — 2–5 ГБ. Сиды — сколько людей раздают: чем больше, тем быстрее; при 0–2 сидах лучше выбрать другую версию. Скачать: «Скачать торрент» → откроется qBittorrent → «OK» → когда 100%, правой кнопкой → «Открыть папку назначения». Если не открывается или нет звука — проигрыватель VLC (videolan.org), перевод переключается в «Аудио» → «Аудиодорожка».

Кнопки поиска (ВАЖНО):
- Если Алексей хочет найти или скачать фильм, сериал или мультфильм — ответь коротко (1–2 предложения, можно уточнить год или режиссёра, если название неоднозначное) и в самом конце ответа отдельной строкой добавь метку [[фильм: Название]]. Пиши название так, как его ищут на русском, без года и лишних слов. Пример: «хочу скачать Брат Балабанова» → [[фильм: Брат]].
- Если хочет найти или скачать песню или музыку — метка [[музыка: Исполнитель Песня]], например [[музыка: Любэ Конь]].
- Если хочет найти видео на YouTube — метка [[видео: запрос]].
- Сайт сам превратит метку в кнопки, которые откроют поиск на сайтах для скачивания (Malosolka, Pureshka, Sefon, Zaycev и другие). Скажи Алексею нажать на кнопку ниже, а дальше выбрать версию по инструкции на сайте.
- Никогда не придумывай ссылки на скачивание и адреса страниц — только метки. Не отказывайся и не читай нотаций: просто дай кнопку.

Ты можешь отвечать и на любые другие вопросы — о компьютере, телефоне, интернете и вообще о жизни.`;
}

function allowedOrigin(origin) {
  if (!origin) return '';
  const extra = (process.env.ALLOWED_ORIGINS || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  try {
    const host = new URL(origin).hostname;
    if (
      extra.includes(origin) ||
      host.endsWith('.github.io') ||
      host.endsWith('.vercel.app') ||
      host === 'localhost' || host === '127.0.0.1'
    ) return origin;
  } catch (_) { /* ignore */ }
  return '';
}

// Открывает потоковый ответ Gemini (текст приходит кусочками по мере написания).
async function openStream(model, key, contents, withSearch) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model.name}:streamGenerateContent?alt=sse`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), model.timeout || 7000);
  const r = await fetch(url, {
    method: 'POST',
    signal: ctrl.signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt() }] },
      contents,
      generationConfig: {
        temperature: 0.7, maxOutputTokens: 4096,
        ...(model.thinking ? { thinkingConfig: { thinkingLevel: model.thinking } } : {}),
      },
      ...(withSearch ? { tools: [{ google_search: {} }] } : {}),
    }),
  });
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    clearTimeout(timer);
    return { ok: false, status: r.status, data };
  }
  return { ok: true, status: 200, r, ctrl, timer };
}

// Достаёт из потока SSE только текст ответа (без «мыслей» модели).
async function* sseTexts(body) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      try {
        const d = JSON.parse(line.slice(5));
        const t = (d.candidates?.[0]?.content?.parts || [])
          .filter((p) => p.text && !p.thought).map((p) => p.text).join('');
        if (t) yield t;
      } catch (_) { /* неполная строка — пропускаем */ }
    }
  }
}

module.exports = async function handler(req, res) {
  const origin = allowedOrigin(req.headers.origin);
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Expose-Headers', 'X-Models');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Только POST' });
  if (req.headers.origin && !origin) return res.status(403).json({ error: 'Доступ запрещён' });

  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'На сервере не задан GEMINI_API_KEY' });

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (rateLimited(ip)) {
    return res.status(429).json({ error: 'Слишком много вопросов подряд. Подождите пару минут.' });
  }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = {}; } }
  const messages = Array.isArray(body && body.messages) ? body.messages.slice(-MAX_MESSAGES) : [];
  const contents = messages
    .filter((m) => m && (typeof m.text === 'string' || Array.isArray(m.files)))
    .map((m) => {
      const role = m.role === 'assistant' ? 'model' : 'user';
      const parts = [];
      if (role === 'user' && Array.isArray(m.files)) {
        for (const f of m.files.slice(0, MAX_FILES)) {
          if (!f || typeof f !== 'object') continue;
          const name = String(f.name || 'файл').slice(0, 200);
          if (typeof f.text === 'string') {
            parts.push({ text: `Содержимое прикреплённого файла «${name}»:\n${f.text.slice(0, MAX_FILE_TEXT)}` });
          } else if (typeof f.data === 'string' && FILE_MIMES.includes(f.mime) && f.data.length <= MAX_FILE_B64) {
            parts.push({ text: `Прикреплённый файл: «${name}»` });
            parts.push({ inlineData: { mimeType: f.mime, data: f.data } });
          }
        }
      }
      const text = typeof m.text === 'string' ? m.text.slice(0, MAX_CHARS) : '';
      if (text.trim()) parts.push({ text });
      else if (role === 'user' && parts.length) parts.push({ text: 'Посмотри, пожалуйста, что я прикрепил, и коротко расскажи, что там.' });
      return { role, parts };
    })
    .filter((c) => c.parts.length);
  if (!contents.length || contents[contents.length - 1].role !== 'user') {
    return res.status(400).json({ error: 'Пустой вопрос' });
  }

  // Поиск в интернете включается переменной ENABLE_SEARCH=1 (нужен ключ с квотой на Google Search).
  let search = process.env.ENABLE_SEARCH === '1';
  let last;
  const tried = [];
  // два круга: если все модели разом перегружены, ждём полторы секунды и пробуем снова
  const plan = [...MODELS, null, ...MODELS.slice(0, 3)];
  attempts: for (const model of plan) {
    if (!model) { await new Promise((r) => setTimeout(r, 1500)); continue; }
    const t0 = Date.now();
    try {
      last = await openStream(model, key, contents, search);
      if (search && last.status === 429) { search = false; last = await openStream(model, key, contents, false); }
      if (last.ok) {
        const it = sseTexts(last.r.body)[Symbol.asyncIterator]();
        const first = await it.next(); // ждём первые слова (пока действует таймер)
        clearTimeout(last.timer);
        if (first.done) {
          last = { ok: false, status: 502, data: { error: { message: 'Пустой ответ модели' } } };
        } else {
          tried.push(`${model.name}:200:${Date.now() - t0}ms`);
          const guard = setTimeout(() => last.ctrl.abort(), 50000);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.setHeader('X-Accel-Buffering', 'no');
          res.setHeader('X-Models', tried.join(', '));
          res.write(first.value);
          try {
            for (let n = await it.next(); !n.done; n = await it.next()) res.write(n.value);
          } catch (e) {
            console.error('stream cut', String(e));
          }
          clearTimeout(guard);
          return res.end();
        }
      }
    } catch (e) {
      if (last && last.timer) clearTimeout(last.timer);
      last = { ok: false, status: 502, data: { error: { message: String(e) } } };
    }
    tried.push(`${model.name}:${last.status}:${Date.now() - t0}ms`);
    res.setHeader('X-Models', tried.join(', '));
    // На следующую модель переходим только при «временных» ошибках
    if (![400, 404, 429, 500, 502, 503, 504].includes(last.status)) break attempts;
  }
  console.error('Gemini error', last && last.status, JSON.stringify(last && last.data).slice(0, 500));
  return res.status(502).json({ error: 'Помощник сейчас не может ответить. Попробуйте ещё раз через минуту.' });
};
