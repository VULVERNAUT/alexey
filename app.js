(function () {
  'use strict';

  // ---------- адрес API ----------
  const cfg = window.SITE_CONFIG || {};
  const onGithub = /\.github\.io$/.test(location.hostname);
  const API_URL = onGithub ? cfg.VERCEL_API_URL : '/api/chat';

  const STORE = 'alexey-chat-v1';
  const MAX_FILES = 4;
  const MAX_PDF = 3.2 * 1024 * 1024;      // байт
  const MAX_PAYLOAD = 3.8 * 1024 * 1024;  // лимит Vercel ~4.5 МБ
  const MAX_TEXT = 100000;                // символов из текстового файла

  const $ = (s) => document.querySelector(s);
  const chat = $('#chat'), log = $('#chat-log'), form = $('#chat-form'),
        input = $('#chat-input'), send = $('#chat-send'), expandBtn = $('#chat-expand'),
        fileInput = $('#chat-file'), pendingBox = $('#chat-pending');

  let history = [];
  try { history = JSON.parse(localStorage.getItem(STORE)) || []; } catch (_) { history = []; }
  let busy = false;
  let pending = [];                 // файлы, выбранные для следующего сообщения
  const fileData = new Map();       // id сообщения -> полные данные файлов (только в памяти)

  function save() {
    const trimmed = history.slice(-60);
    try { localStorage.setItem(STORE, JSON.stringify(trimmed)); }
    catch (_) {
      // не хватило места — убираем миниатюры
      try { localStorage.setItem(STORE, JSON.stringify(trimmed.map((m) => m.files ? { ...m, files: m.files.map(({ name, kind }) => ({ name, kind })) } : m))); } catch (_) {}
    }
  }

  // ---------- метки помощника: [[фильм: …]], [[музыка: …]], [[видео: …]] ----------
  const MARK = /\[\[\s*(фильм|музыка|видео)\s*:\s*([^\]\n]{1,120})\]\]/gi;
  const stripMarks = (t) => t.replace(MARK, '').replace(/\[\[[^\]]*$/, '').replace(/\n{3,}/g, '\n\n').trim();
  function marks(t) {
    const out = []; let m; MARK.lastIndex = 0;
    while ((m = MARK.exec(t))) out.push({ kind: m[1].toLowerCase(), q: m[2].trim() });
    return out.slice(0, 3);
  }

  // ---------- безопасный мини-markdown ----------
  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function inline(s) {
    return s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
  }
  function md(text) {
    const lines = esc(stripMarks(text)).split('\n');
    let html = '', list = null, para = [];
    const flushP = () => { if (para.length) { html += '<p>' + para.map(inline).join('<br>') + '</p>'; para = []; } };
    const closeL = () => { if (list) { html += '</' + list + '>'; list = null; } };
    for (const raw of lines) {
      const line = raw.trimEnd();
      let m;
      if (!line.trim()) { flushP(); closeL(); continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushP(); closeL(); html += '<hr>'; continue; }
      if ((m = line.match(/^\s*#{1,6}\s+(.*)$/))) { flushP(); closeL(); html += '<h4>' + inline(m[1]) + '</h4>'; continue; }
      if ((m = line.match(/^\s*[-*•]\s+(.*)$/))) {
        flushP(); if (list !== 'ul') { closeL(); html += '<ul>'; list = 'ul'; }
        html += '<li>' + inline(m[1]) + '</li>'; continue;
      }
      if ((m = line.match(/^\s*(\d+)[.)]\s+(.*)$/))) {
        flushP(); if (list !== 'ol') { closeL(); html += '<ol start="' + m[1] + '">'; list = 'ol'; }
        html += '<li>' + inline(m[2]) + '</li>'; continue;
      }
      closeL(); para.push(line);
    }
    flushP(); closeL();
    return html;
  }
  function plain(text) {
    return stripMarks(text).replace(/^\s*([-*_])(\s*\1){2,}\s*$/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^\s*#{1,6}\s+/gm, '');
  }

  // ---------- чтение файлов ----------
  const toBase64 = (buf) => {
    const bytes = new Uint8Array(buf); let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('img')); };
      img.src = url;
    });
  }
  function drawJpeg(img, max, q) {
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q);
  }

  // Достаём текст из Word (.docx): это zip-архив, текст лежит в word/document.xml
  async function docxText(buf) {
    const dv = new DataView(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('docx');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    for (let n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(buf, p + 46, nlen));
      if (name === 'word/document.xml') {
        const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
        let data = new Uint8Array(buf, start, csize);
        if (method === 8) {
          const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
          data = new Uint8Array(await new Response(stream).arrayBuffer());
        }
        const xml = dec.decode(data);
        return xml
          .replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n')
          .replace(/<[^>]+>/g, '')
          .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
          .replace(/\n{3,}/g, '\n\n').trim();
      }
      p += 46 + nlen + elen + clen;
    }
    throw new Error('docx');
  }

  async function readFile(file) {
    const name = file.name || 'файл';
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (file.type.startsWith('image/') || ['heic', 'heif'].includes(ext)) {
      try {
        const img = await loadImage(file);
        const full = drawJpeg(img, 1600, 0.85);
        return { name, kind: 'image', mime: 'image/jpeg', data: full.split(',')[1], thumb: drawJpeg(img, 240, 0.7) };
      } catch (_) {
        // браузер не умеет показать (например, HEIC с iPhone) — отправим как есть
        if (file.size > MAX_PDF) throw new Error(`Фото «${name}» слишком большое.`);
        const mime = file.type || (ext === 'heic' ? 'image/heic' : 'image/heif');
        return { name, kind: 'image', mime, data: toBase64(await file.arrayBuffer()) };
      }
    }
    if (file.type === 'application/pdf' || ext === 'pdf') {
      if (file.size > MAX_PDF) throw new Error(`PDF «${name}» больше 3 МБ — такой файл не отправить.`);
      return { name, kind: 'file', mime: 'application/pdf', data: toBase64(await file.arrayBuffer()) };
    }
    if (ext === 'docx') {
      let text;
      try { text = await docxText(await file.arrayBuffer()); }
      catch (_) { throw new Error(`Не получилось прочитать «${name}». Сохраните его как PDF и отправьте ещё раз.`); }
      return { name, kind: 'file', text: text.slice(0, MAX_TEXT) };
    }
    if (ext === 'doc') throw new Error(`Старый формат .doc не поддерживается. Откройте «${name}» в Word и сохраните как .docx или PDF.`);
    if (file.type.startsWith('text/') || ['txt', 'csv', 'md', 'json'].includes(ext)) {
      return { name, kind: 'file', text: (await file.text()).slice(0, MAX_TEXT) };
    }
    throw new Error(`Файл «${name}» не подходит. Можно отправить фото, PDF, Word (.docx) или текстовый файл.`);
  }

  async function addFiles(list) {
    for (const f of Array.from(list)) {
      if (pending.length >= MAX_FILES) { notice(`Можно прикрепить не больше ${MAX_FILES} файлов за раз.`); break; }
      try { pending.push(await readFile(f)); }
      catch (e) { notice(e.message); }
    }
    renderPending();
    input.focus();
  }

  const X_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  const FILE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';

  function renderPending() {
    pendingBox.innerHTML = '';
    pending.forEach((f, i) => {
      const chip = document.createElement('div');
      chip.className = 'pchip';
      chip.innerHTML = (f.thumb ? `<img src="${f.thumb}" alt="">` : FILE_ICON) + `<span></span><button type="button" title="Убрать" aria-label="Убрать">${X_ICON}</button>`;
      chip.querySelector('span').textContent = f.name;
      chip.querySelector('button').onclick = () => { pending.splice(i, 1); renderPending(); };
      pendingBox.appendChild(chip);
    });
  }

  function notice(text) {
    history.push({ role: 'assistant', text, error: true });
    render();
  }

  // ---------- отрисовка ----------
  function bubble(m) {
    const div = document.createElement('div');
    if (m.role === 'user') {
      div.className = 'msg user';
      if (m.files && m.files.length) {
        const box = document.createElement('div'); box.className = 'msg-files';
        m.files.forEach((f) => {
          if (f.thumb) { const im = document.createElement('img'); im.src = f.thumb; im.alt = f.name; box.appendChild(im); }
          else { const c = document.createElement('span'); c.className = 'fchip'; c.textContent = (f.kind === 'image' ? 'Фото: ' : 'Файл: ') + f.name; box.appendChild(c); }
        });
        div.appendChild(box);
      }
      if (m.text) div.appendChild(document.createTextNode(m.text));
    } else {
      div.className = 'msg bot' + (m.error ? ' err' : '');
      div.innerHTML = md(m.text);
      const acts = m.error ? [] : marks(m.text);
      if (acts.length && window.SITE_FIND) {
        acts.forEach((a) => {
          const list = window.SITE_FIND(a.kind, a.q);
          if (!list.length) return;
          const box = document.createElement('div'); box.className = 'msg-actions';
          const cap = document.createElement('div'); cap.className = 'msg-actions-cap';
          cap.textContent = (a.kind === 'фильм' ? 'Найти фильм «' : a.kind === 'музыка' ? 'Найти песню «' : 'Найти видео «') + a.q + '»:';
          box.appendChild(cap);
          list.forEach((src, i) => {
            const b = document.createElement('button'); b.type = 'button';
            b.className = i === 0 ? 'main' : '';
            b.textContent = src.name + (src.inside ? '' : ' ↗');
            b.onclick = () => { if (src.inside) closeChat(); src.run(); };
            box.appendChild(b);
          });
          div.appendChild(box);
        });
      }
      if (!m.error) {
        const tools = document.createElement('div');
        tools.className = 'msg-tools';
        const copy = document.createElement('button');
        copy.type = 'button'; copy.textContent = 'Копировать';
        copy.onclick = async () => {
          const t = plain(m.text);
          try { await navigator.clipboard.writeText(t); }
          catch (_) {
            const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta);
            ta.select(); document.execCommand('copy'); ta.remove();
          }
          copy.textContent = 'Скопировано'; setTimeout(() => (copy.textContent = 'Копировать'), 1800);
        };
        tools.appendChild(copy);
        div.appendChild(tools);
      }
    }
    return div;
  }

  function hello() {
    const d = document.createElement('div');
    d.className = 'chat-hello';
    d.innerHTML = '<p>Здравствуйте, Алексей! Спросите что угодно, попросите написать текст или прикрепите фото или документ — скрепка слева от поля ввода.</p>';
    const sugs = document.createElement('div');
    sugs.className = 'chat-sugs';
    ['Как скачать видео с YouTube?', 'Как зайти в WhatsApp на компьютере?', 'Составь письмо начальнику'].forEach((q) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = q;
      b.onclick = () => ask(q); sugs.appendChild(b);
    });
    d.appendChild(sugs);
    return d;
  }

  function render() {
    log.innerHTML = '';
    if (!history.length) log.appendChild(hello());
    history.forEach((m) => log.appendChild(bubble(m)));
    log.scrollTop = log.scrollHeight;
  }

  // ---------- открыть / закрыть / развернуть / очистить ----------
  function openChat() {
    chat.hidden = false; document.body.classList.add('chat-open');
    render(); setTimeout(() => input.focus(), 50);
  }
  function closeChat() { chat.hidden = true; document.body.classList.remove('chat-open'); }
  document.querySelectorAll('[data-open-chat]').forEach((b) => b.addEventListener('click', openChat));
  $('#chat-close').onclick = closeChat;
  function setBig(big) {
    chat.classList.toggle('big', big);
    expandBtn.title = big ? 'Свернуть' : 'Развернуть';
    expandBtn.setAttribute('aria-label', expandBtn.title);
  }
  expandBtn.onclick = () => {
    const big = !chat.classList.contains('big');
    setBig(big);
    try { localStorage.setItem(STORE + '-big', big ? '1' : ''); } catch (_) {}
    log.scrollTop = log.scrollHeight;
  };
  try { if (localStorage.getItem(STORE + '-big')) setBig(true); } catch (_) {}
  $('#chat-clear').onclick = () => {
    if (!history.length) return;
    if (confirm('Очистить всю переписку с помощником?')) { history = []; fileData.clear(); save(); render(); }
  };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !chat.hidden) closeChat(); });

  // ---------- файлы: скрепка, перетаскивание, вставка ----------
  $('#chat-attach').onclick = () => fileInput.click();
  fileInput.onchange = () => { addFiles(fileInput.files); fileInput.value = ''; };
  chat.addEventListener('dragover', (e) => { e.preventDefault(); chat.classList.add('drag'); });
  chat.addEventListener('dragleave', (e) => { if (!chat.contains(e.relatedTarget)) chat.classList.remove('drag'); });
  chat.addEventListener('drop', (e) => { e.preventDefault(); chat.classList.remove('drag'); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });
  input.addEventListener('paste', (e) => {
    const files = Array.from(e.clipboardData.files || []);
    if (files.length) { e.preventDefault(); addFiles(files); }
  });

  // ---------- отправка ----------
  function payload() {
    let budget = MAX_PAYLOAD;
    const out = [];
    const msgs = history.filter((m) => !m.error);
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      const item = { role: m.role, text: m.text || '' };
      const full = m.id && fileData.get(m.id);
      if (full) {
        item.files = [];
        for (const f of full) {
          const size = (f.data || f.text || '').length;
          if (size <= budget) { budget -= size; item.files.push(f.data ? { name: f.name, mime: f.mime, data: f.data } : { name: f.name, text: f.text }); }
          else item.text += `\n[файл «${f.name}» не отправлен повторно]`;
        }
      } else if (m.files && m.files.length) {
        item.text += '\n[ранее прикреплённые файлы: ' + m.files.map((f) => f.name).join(', ') + ']';
      }
      out.unshift(item);
    }
    return out;
  }

  async function ask(text) {
    text = (text || '').trim();
    if ((!text && !pending.length) || busy) return;
    if (chat.hidden) openChat();
    busy = true; send.disabled = true;

    const msg = { role: 'user', text, id: Date.now() + '-' + Math.random().toString(36).slice(2) };
    if (pending.length) {
      msg.files = pending.map(({ name, kind, thumb }) => ({ name, kind, thumb }));
      fileData.set(msg.id, pending);
      if (!text) msg.text = '';
      pending = []; renderPending();
    }
    history.push(msg); save(); render();
    input.value = ''; autosize();

    const typing = document.createElement('div');
    typing.className = 'msg bot typing';
    typing.innerHTML = '<span></span><span></span><span></span>';
    log.appendChild(typing); log.scrollTop = log.scrollHeight;

    let reply;
    try {
      if (!API_URL) throw new Error('Помощник ещё не подключён: в файле config.js не указан адрес сервера.');
      const r = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: payload() }),
      });
      if (r.status === 413) throw new Error('Файлы слишком большие. Попробуйте отправить их по одному.');
      const type = r.headers.get('content-type') || '';
      if (r.ok && type.startsWith('text/plain') && r.body) {
        // ответ приходит по кусочкам — показываем текст по мере написания
        const live = document.createElement('div');
        live.className = 'msg bot';
        typing.replaceWith(live);
        const reader = r.body.getReader(), dec = new TextDecoder();
        let acc = '', frame = 0;
        const paint = () => {
          frame = 0; live.innerHTML = md(acc);
          if (log.scrollHeight - log.scrollTop - log.clientHeight < 120) log.scrollTop = log.scrollHeight;
        };
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            acc += dec.decode(value, { stream: true });
            if (!frame) frame = requestAnimationFrame(paint);
          }
        } catch (_) {
          if (!acc) throw new TypeError('stream');
          acc += '\n\n(ответ прервался — можно спросить ещё раз)';
        }
        acc = acc.trim();
        if (!acc) throw new Error('Помощник сейчас не отвечает. Попробуйте ещё раз через минуту.');
        reply = { role: 'assistant', text: acc };
      } else {
        const data = await r.json().catch(() => ({}));
        if (!r.ok || !data.text) throw new Error(data.error || 'Помощник сейчас не отвечает. Попробуйте ещё раз через минуту.');
        reply = { role: 'assistant', text: data.text };
      }
    } catch (e) {
      const m = e instanceof TypeError ? 'Нет связи с помощником. Проверьте интернет и попробуйте ещё раз.' : e.message;
      reply = { role: 'assistant', text: m, error: true };
    }
    history.push(reply);
    if (!reply.error) save();
    busy = false; send.disabled = false;
    render(); input.focus();
  }

  form.addEventListener('submit', (e) => { e.preventDefault(); ask(input.value); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(input.value); }
  });
  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; }
  input.addEventListener('input', autosize);
  document.querySelectorAll('[data-ask]').forEach((b) => b.addEventListener('click', () => ask(b.dataset.ask)));
})();

// ---------- Анимации: шапка, смена слов, параллакс, появление при прокрутке ----------
(function () {
  'use strict';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const top = document.getElementById('top');
  const heroEl = document.getElementById('hero');
  let heroH = heroEl ? heroEl.offsetHeight : 0;
  addEventListener('resize', () => { heroH = heroEl ? heroEl.offsetHeight : 0; }, { passive: true });
  let ticking = false;
  const onScroll = () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      top.classList.toggle('scrolled', scrollY > 30);
      top.classList.toggle('light', !!heroEl && scrollY > heroH - 72);
    });
  };
  addEventListener('scroll', onScroll, { passive: true }); onScroll();

  // появление при прокрутке, с небольшой «лесенкой»
  const groups = new Map();
  document.querySelectorAll('.reveal').forEach((el) => {
    const parent = el.parentElement;
    const i = groups.get(parent) || 0; groups.set(parent, i + 1);
    el.style.setProperty('--d', Math.min(i, 8) * 0.06 + 's');
  });
  if ('IntersectionObserver' in window && !reduce) {
    const io = new IntersectionObserver((entries) => entries.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }), { threshold: 0.12, rootMargin: '0px 0px -40px 0px' });
    document.querySelectorAll('.reveal').forEach((el) => io.observe(el));
  } else {
    document.querySelectorAll('.reveal').forEach((el) => el.classList.add('in'));
  }

  // анимации на паузе, когда блок не виден
  if ('IntersectionObserver' in window) {
    const po = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle('paused', !e.isIntersecting)));
    document.querySelectorAll('.hero, .ai-promo').forEach((el) => po.observe(el));
  }

  // сменяющиеся слова в заголовке
  const word = document.querySelector('.rot-word');
  const words = ['в пару кликов', 'без лишних вопросов', 'просто и понятно', 'с умным помощником'];
  let wi = 0;
  if (word && !reduce) setInterval(() => {
    if (document.hidden || (heroEl && heroEl.classList.contains('paused'))) return;
    word.classList.add('out');
    setTimeout(() => {
      wi = (wi + 1) % words.length; word.textContent = words[wi];
      word.classList.remove('out'); word.classList.add('pre');
      void word.offsetWidth; word.classList.remove('pre');
    }, 350);
  }, 2800);

  // параллакс карточек и свечение за курсором
  const hero = document.getElementById('hero');
  const cards = hero ? hero.querySelectorAll('[data-depth]') : [];
  if (hero && !reduce && matchMedia('(pointer: fine)').matches) {
    let raf = 0, x = 0, y = 0, gx = 0, gy = 0;
    const glow = hero.querySelector('.glow');
    hero.addEventListener('pointermove', (e) => {
      const r = hero.getBoundingClientRect();
      x = (e.clientX - r.left) / r.width - 0.5; y = (e.clientY - r.top) / r.height - 0.5;
      gx = e.clientX - r.left; gy = e.clientY - r.top;
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        if (glow) glow.style.transform = `translate3d(${gx}px, ${gy}px, 0)`;
        cards.forEach((c) => { const d = +c.dataset.depth; c.style.transform = `translate3d(${-x * d}px, ${-y * d}px, 0)`; });
      });
    });
    hero.addEventListener('pointerleave', () => cards.forEach((c) => (c.style.transform = '')));
  }
})();

// ---------- Поиск прямо с сайта ----------
(function () {
  'use strict';
  const form = document.getElementById('finder');
  if (!form) return;
  const q = document.getElementById('finder-q'), hint = document.getElementById('finder-hint');
  const player = document.getElementById('player'), frame = document.getElementById('player-frame'), dl = document.getElementById('player-dl');
  const tabs = form.querySelectorAll('[data-where]');
  let where = 'video';
  const conf = {
    video: { ph: 'Название видео или ссылка на YouTube', hint: 'Результаты откроются на YouTube. Ссылку на видео можно вставить сюда — оно откроется прямо на сайте, и его можно будет скачать.',
             url: (t) => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(t) },
    music: { ph: 'Исполнитель или песня, например: Любэ Конь', hint: 'Результаты Sefon откроются в новой вкладке (Sefon не разрешает показывать себя внутри других сайтов) — нажмите на песню, затем «Скачать».',
             url: (t) => 'https://sefon.pro/search/?q=' + encodeURIComponent(t) },
    movie: { ph: 'Название фильма, например: Брат 2', hint: 'Результаты Malosolka откроются прямо здесь. Как выбрать версию — в инструкции «Скачать фильм» ниже.',
             url: (t) => 'https://ru.malosolka.su/index.php?do=search&subaction=search&story=' + encodeURIComponent(t) },
  };
  // запасные сайты — если на основном не нашлось
  const alts = {
    music: [
      { name: 'Zaycev.net', url: (t) => 'https://zaycev.net/?query_search=' + encodeURIComponent(t),
        tip: 'Zaycev откроется в новой вкладке: нажмите на песню, затем кнопку скачивания.' },
      { name: 'YouTube → MP3', url: (t) => 'https://www.youtube.com/results?search_query=' + encodeURIComponent(t),
        tip: 'Найдите песню на YouTube, скопируйте ссылку и вставьте её во вкладку «Видео» — под видео нажмите «Скачать» и на SaveFrom выберите вариант «Аудио» или MP3.' },
    ],
    movie: [
      { name: 'Pureshka', inside: true, url: (t) => 'https://pureshka.com/index.php?do=search&subaction=search&story=' + encodeURIComponent(t) },
      { name: 'Fast-torrent', url: () => 'http://fast-torrent.club/',
        tip: 'Fast-torrent откроется на главной странице — введите название фильма в поиск на самом сайте.' },
    ],
  };
  // для кнопок в ответах помощника
  const go = (url, inside) => (inside && window.openInside ? window.openInside(url) : window.open(url, '_blank', 'noopener'));
  window.SITE_FIND = (kind, t) => {
    const key = kind === 'фильм' ? 'movie' : kind === 'музыка' ? 'music' : 'video';
    const main = { name: key === 'movie' ? 'Malosolka' : key === 'music' ? 'Sefon' : 'YouTube', inside: key === 'movie', url: conf[key].url };
    return [main, ...(alts[key] || [])].map((a) => ({ name: a.name, inside: !!a.inside, run: () => go(a.url(t), a.inside) }));
  };
  const altBox = document.getElementById('finder-alt');
  function renderAlts() {
    altBox.querySelectorAll('button').forEach((b) => b.remove());
    const list = alts[where] || [];
    altBox.hidden = !list.length;
    list.forEach((a) => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = a.name;
      b.onclick = () => {
        const t = q.value.trim();
        if (!t) { q.focus(); return; }
        hint.textContent = a.tip || conf[where].hint;
        if (a.inside && window.openInside) window.openInside(a.url(t));
        else window.open(a.url(t), '_blank', 'noopener');
      };
      altBox.appendChild(b);
    });
  }
  function setWhere(w) {
    where = w;
    renderAlts();
    tabs.forEach((b) => { const on = b.dataset.where === w; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    q.placeholder = conf[w].ph; hint.textContent = conf[w].hint;
  }
  tabs.forEach((b) => b.addEventListener('click', () => { setWhere(b.dataset.where); q.focus(); }));

  function ytId(text) {
    const m = text.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/i);
    return m && m[1];
  }
  function showVideo(id) {
    frame.src = 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&rel=0';
    dl.href = 'https://www.ssyoutube.com/watch?v=' + id;
    player.hidden = false;
    player.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  document.getElementById('player-close').onclick = () => { player.hidden = true; frame.src = 'about:blank'; };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const t = q.value.trim();
    if (!t) { q.focus(); return; }
    const id = ytId(t);
    if (id) { setWhere('video'); showVideo(id); return; }
    if (where === 'movie' && window.openInside) window.openInside(conf[where].url(t));
    else window.open(conf[where].url(t), '_blank', 'noopener');
  });
  q.addEventListener('input', () => { if (ytId(q.value)) hint.textContent = 'Это ссылка на видео — нажмите «Найти», и оно откроется прямо здесь.'; });
})();

// ---------- Встроенное окно: сайты открываются прямо на этой странице ----------
(function () {
  'use strict';
  const box = document.getElementById('viewer');
  if (!box) return;
  const frame = document.getElementById('viewer-frame'), title = document.getElementById('viewer-title'),
        host = document.getElementById('viewer-host'), ext = document.getElementById('viewer-ext'),
        loading = document.getElementById('viewer-loading');
  const names = { 'sefon.pro': 'Музыка — Sefon', 'ru.malosolka.su': 'Фильмы — Malosolka', 'pureshka.com': 'Фильмы — Pureshka' };

  function open(url) {
    const h = new URL(url).hostname;
    title.textContent = names[h] || h; host.textContent = h;
    ext.href = url;
    loading.hidden = false;
    frame.src = url;
    box.hidden = false; document.body.classList.add('viewer-open');
  }
  function close() {
    box.hidden = true; document.body.classList.remove('viewer-open');
    frame.src = 'about:blank';
  }
  frame.addEventListener('load', () => { loading.hidden = true; });
  document.getElementById('viewer-close').onclick = close;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !box.hidden) close(); });

  // ссылки на эти сайты открываем внутри
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-inside]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault(); open(a.href);
  });
  window.openInside = open;
})();
