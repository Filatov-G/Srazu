// ui.js — экранирование HTML, тосты, применение темы, шаблоны списков.

export const ACCENTS = {
  violet: '#7c5cff',
  teal: '#22b8a6',
  amber: '#f0a13c',
  rose: '#ef5f8f',
  green: '#57b757',
  blue: '#3f8efc',
};
export const ACCENT_ORDER = ['violet', 'teal', 'blue', 'amber', 'rose', 'green'];
export const ACCENT_NAMES = { violet: 'Фиалка', teal: 'Бирюза', blue: 'Лазурь', amber: 'Янтарь', rose: 'Роза', green: 'Луг' };

// ---- Экранирование: любое внешнее значение проходит через esc ----
const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);
}
// Для значений в атрибутах-параметрах (id трека и т.п.)
export function escAttr(s) { return esc(s); }

// ---- Тосты ----
export function toast(message, kind = 'info', ms = 3600) {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'error' ? ' toast--error' : '');
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// ---- Применение настроек вида ----
export function applyAppearance(settings) {
  const root = document.documentElement;
  root.dataset.theme = settings.theme || 'dark';
  root.dataset.accent = settings.accent || 'violet';
  root.dataset.radius = settings.radius || 'medium';
  root.dataset.anim = settings.animations ? 'on' : 'off';
  root.dataset.font = settings.fontSize || 'medium';
  const color = ACCENTS[settings.accent] || ACCENTS.violet;
  root.style.setProperty('--accent', color);
  // Мягкая подложка от акцента
  const hex = color.replace('#', '');
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16);
  root.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.16)`);
}

// ---- Время ----
export function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}

export function fmtDate(ts) {
  try { return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }); }
  catch (_) { return ''; }
}

// ---- Шаблоны ----
export function trackRow(track, { current = false, liked = false, showWhole = false } = {}) {
  const art = track.artwork
    ? `<img class="track-art" src="${escAttr(track.artwork)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">`
    : `<div class="track-art card-art--ph" aria-hidden="true">♪</div>`;
  const badge = track.kind === 'preview'
    ? '<span class="badge badge--preview" title="Фрагмент 30 секунд">30 с</span>'
    : (track.source === 'openverse' ? '<span class="badge" title="Полный трек Creative Commons">CC</span>' : '');
  const whole = track.kind === 'preview' && track.pageUrl
    ? `<a class="whole" href="${escAttr(track.pageUrl)}" target="_blank" rel="noopener noreferrer">целиком ↗</a>`
    : (track.pageUrl && showWhole ? `<a class="whole" href="${escAttr(track.pageUrl)}" target="_blank" rel="noopener noreferrer">источник ↗</a>` : '');
  return `
  <button class="track${current ? ' track--current' : ''}" data-play="${escAttr(track.id)}" type="button"
          aria-label="Воспроизвести ${escAttr(track.title)} — ${escAttr(track.artist)}">
    ${art}
    <span class="track-info">
      ${current ? '<span class="eq-mini" aria-hidden="true"><i></i><i></i><i></i></span>' : ''}
      <span class="track-name">${esc(track.title)}</span>
      <span class="track-sub">${esc(track.artist)}${track.album ? ' · ' + esc(track.album) : ''}</span>
    </span>
    <span class="track-actions">
      ${whole}
      ${badge}
      <span class="track-btn like-btn${liked ? ' track-btn--liked' : ''}" data-like="${escAttr(track.id)}"
            role="button" tabindex="0" aria-pressed="${liked}" aria-label="${liked ? 'Убрать из любимого' : 'Лайк'}">♥</span>
      <span class="track-btn add-btn" data-add="${escAttr(track.id)}"
            role="button" tabindex="0" aria-label="Добавить в плейлист">＋</span>
    </span>
  </button>`;
}

export function card(track, { current = false } = {}) {
  const art = track.artwork
    ? `<img class="card-art" src="${escAttr(track.artwork)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">`
    : `<div class="card-art card-art--ph" aria-hidden="true">♪</div>`;
  return `
  <button class="card${current ? ' track--current' : ''}" data-play="${escAttr(track.id)}" type="button"
          aria-label="Воспроизвести ${escAttr(track.title)} — ${escAttr(track.artist)}">
    ${art}
    <span class="card-badges">${track.kind === 'preview' ? '<span class="badge badge--preview">30 с</span>' : ''}</span>
    <span class="card-name">${esc(track.title)}</span>
    <span class="card-sub">${esc(track.artist)}</span>
  </button>`;
}

export function skeletons(n = 4) {
  return Array.from({ length: n }, () => '<div class="skeleton"></div>').join('');
}

export function emptyState(message, btnLabel = null, btnData = '') {
  return `<div class="status">${esc(message)}${btnLabel ? `<br><button class="btn" ${btnData}>${esc(btnLabel)}</button>` : ''}</div>`;
}
