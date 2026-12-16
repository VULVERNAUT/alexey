(function () {
  'use strict';

  // ---------- адрес API ----------
  const cfg = window.SITE_CONFIG || {};
  const onGithub = /\.github\.io$/.test(location.hostname);
  const API_URL = onGithub ? cfg.VERCEL_API_URL : '/api/chat';

  const STORE = 'alexey-chat-v1';
  const $ = (s) => document.querySelector(s);
  const chat = $('#chat'), log = $('#chat-log'), form = $('#chat-form'),
        input = $('#chat-input'), send = $('#chat-send'), expandBtn = $('#chat-expand');

  let history = [];
  try { history = JSON.parse(localStorage.getItem(STORE)) || []; } catch (_) { history = []; }
  let busy = false;

  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(history.slice(-60))); } catch (_) {} };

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
    const lines = esc(text).split('\n');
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
    return text.replace(/^\s*([-*_])(\s*\1){2,}\s*$/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/^\s*#{1,6}\s+/gm, '');
  }

  // ---------- отрисовка ----------
  function bubble(m) {
    const div = document.createElement('div');
    if (m.role === 'user') {
      div.className = 'msg user';
      div.textContent = m.text;
    } else {
      div.className = 'msg bot' + (m.error ? ' err' : '');
      div.innerHTML = md(m.text);
      if (!m.error) {
        const tools = document.createElement('div');
        tools.className = 'msg-tools';
        const copy = document.createElement('button');
        copy.type = 'button'; copy.textContent = '📋 Копировать';
        copy.onclick = async () => {
          const t = plain(m.text);
          try { await navigator.clipboard.writeText(t); }
          catch (_) {
            const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta);
            ta.select(); document.execCommand('copy'); ta.remove();
          }
          copy.textContent = '✅ Скопировано'; setTimeout(() => (copy.textContent = '📋 Копировать'), 1800);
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
    d.innerHTML = '<div class="big-emoji">👋</div><p><b>Здравствуйте, Алексей!</b><br>Я ваш помощник. Спросите что угодно — как что-то сделать на компьютере, или попросите написать письмо или текст.</p>';
    const sugs = document.createElement('div');
    sugs.className = 'chat-sugs';
    ['Как скачать видео с YouTube?', 'Как зайти в WhatsApp на компьютере?', 'Напиши поздравление другу', 'Составь письмо начальнику'].forEach((q) => {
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
  expandBtn.onclick = () => {
    const big = chat.classList.toggle('big');
    expandBtn.textContent = big ? '⤡' : '⤢';
    expandBtn.title = big ? 'Свернуть' : 'Развернуть';
    try { localStorage.setItem(STORE + '-big', big ? '1' : ''); } catch (_) {}
    log.scrollTop = log.scrollHeight;
  };
  try { if (localStorage.getItem(STORE + '-big')) { chat.classList.add('big'); expandBtn.textContent = '⤡'; expandBtn.title = 'Свернуть'; } } catch (_) {}
  $('#chat-clear').onclick = () => {
    if (!history.length) return;
    if (confirm('Очистить всю переписку с помощником?')) { history = []; save(); render(); }
  };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !chat.hidden) closeChat(); });

  // ---------- отправка ----------
  async function ask(text) {
    text = (text || '').trim();
    if (!text || busy) return;
    if (chat.hidden) openChat();
    busy = true; send.disabled = true;
    history.push({ role: 'user', text }); save(); render();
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
        body: JSON.stringify({ messages: history.filter((m) => !m.error).map(({ role, text }) => ({ role, text })) }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok || !data.text) throw new Error(data.error || 'Помощник сейчас не отвечает. Попробуйте ещё раз через минуту.');
      reply = { role: 'assistant', text: data.text };
    } catch (e) {
      const msg = e instanceof TypeError ? 'Нет связи с помощником. Проверьте интернет и попробуйте ещё раз.' : e.message;
      reply = { role: 'assistant', text: '😕 ' + msg, error: true };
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

  // ---------- конфетти при первом открытии за день ----------
  (function confetti() {
    const key = 'alexey-confetti-' + new Date().toDateString();
    try { if (localStorage.getItem(key)) return; localStorage.setItem(key, '1'); } catch (_) {}
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const c = $('#confetti'), ctx = c.getContext('2d');
    const W = (c.width = innerWidth), H = (c.height = innerHeight);
    const colors = ['#e8b04b', '#e53935', '#4285f4', '#34a853', '#ffffff', '#9c27b0'];
    const ps = Array.from({ length: 160 }, () => ({
      x: Math.random() * W, y: -20 - Math.random() * H * 0.6, r: 4 + Math.random() * 6,
      vx: -1.5 + Math.random() * 3, vy: 2 + Math.random() * 3, a: Math.random() * 6, va: -0.15 + Math.random() * 0.3,
      c: colors[(Math.random() * colors.length) | 0],
    }));
    const start = performance.now();
    (function frame(t) {
      ctx.clearRect(0, 0, W, H);
      ps.forEach((p) => {
        p.x += p.vx; p.y += p.vy; p.a += p.va;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillStyle = p.c;
        ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); ctx.restore();
      });
      if (t - start < 5500) requestAnimationFrame(frame); else ctx.clearRect(0, 0, W, H);
    })(start);
  })();
})();
