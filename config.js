// Адрес серверной части помощника (там хранится ключ Gemini).
// Если сайт открыт с Vercel — подходит относительный адрес "/api/chat".
// Если сайт открыт с GitHub Pages (*.github.io) — нужен полный адрес Vercel,
// например: "https://alexeydsds.vercel.app/api/chat"
window.SITE_CONFIG = {
  VERCEL_API_URL: 'https://alexeydsds.vercel.app/api/chat',
};
