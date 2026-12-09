// store.js — состояние приложения, localStorage, миграции, экспорт/импорт.
// Чистая логика (без обращений к DOM) — чтобы тесты могли импортировать файл.

export const STATE_KEY = 'srazu.state.v1';
export const POSITION_KEY = 'srazu.position.v1';
export const CACHE_KEY = 'srazu.cache.v1';
export const STATE_VERSION = 1;

export function defaultSettings() {
  return {
    theme: 'dark',
    accent: 'violet',
    radius: 'medium',
    fontSize: 'medium',
    animations: true,
    crossfade: 0,          // 0–12 секунд; 0 = мгновенный переход
    autoplay: true,        // автопереход к следующему треку
    showPreviews: true,    // показывать превью в поиске и подборках
  };
}

export function defaultState() {
  return {
    version: STATE_VERSION,
    tracks: {},        // id -> {id, title, artist, album, source:'openverse'|'itunes', kind:'full'|'preview', url, durationMs, artwork, pageUrl, license, licenseUrl, provider, addedTs}
    likes: {},         // id -> ts
    plays: {},         // id -> {count, listened (мс), expected (мс), lastTs, hardSkips, hidden}
    artists: {},       // key -> {likes, plays, lastTs}
    playlists: {},     // id -> {id, name, trackIds: [], createdAt, updatedAt}
    queries: [],       // [{q, ts}] — недавние поисковые запросы
    queue: { ids: [], index: -1 },
    last: { id: null, pos: 0, ts: 0 }, // «Продолжить»: последний трек и позиция
    settings: defaultSettings(),
  };
}

export function newId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

// ---- Миграции ----
export function migrate(raw) {
  if (!raw || typeof raw !== 'object') return defaultState();
  if (raw.version !== STATE_VERSION) raw.version = STATE_VERSION;
  const def = defaultState();
  for (const key of Object.keys(def)) {
    if (raw[key] === undefined) raw[key] = clone(def[key]);
  }
  // Очистка некорректных записей
  if (typeof raw.tracks !== 'object' || raw.tracks === null) raw.tracks = {};
  for (const key of Object.keys(def)) {
    if (raw[key] === null || typeof raw[key] !== typeof def[key]) raw[key] = clone(def[key]);
  }
  return raw;
}

export function loadState() {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (!raw) return defaultState();
    return migrate(JSON.parse(raw));
  } catch (e) {
    return defaultState();
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
    return true;
  } catch (e) {
    // Переполнение: сначала чистим кэш API, потом урезаем каталог. Лайки не трогаем.
    try { localStorage.removeItem(CACHE_KEY); } catch (_) {}
    const trimmed = trimCatalog(state, 0.5);
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(trimmed));
      return true;
    } catch (e2) {
      try { localStorage.setItem(STATE_KEY, JSON.stringify(minimalState(trimmed))); } catch (_) {}
      return false;
    }
  }
}

// Урезание каталога: убираем неупомянутые где-либо треки без лайков и истории.
export function trimCatalog(state, factor = 0.5) {
  const s = clone(state);
  const used = new Set();
  for (const list of [s.queue.ids]) for (const id of list || []) used.add(id);
  for (const pl of Object.values(s.playlists || {})) for (const id of pl.trackIds) used.add(id);
  const kept = {};
  for (const [id, t] of Object.entries(s.tracks)) {
    const keep =
      s.likes[id] != null || s.plays[id] != null || used.has(id) ||
      Math.random() < factor;
    if (keep) kept[id] = t;
  }
  s.tracks = kept;
  return s;
}

// При совсем критичной нехватке места: состояние без каталога, но с лайками и историей.
function minimalState(state) {
  return clone({ ...state, tracks: {} });
}

// ---- Позиция «Продолжить»: отдельный маленький ключ, пишем каждые 4 секунды ----
export function savePosition(id, posSec) {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify({ id, pos: Math.max(0, posSec), ts: Date.now() }));
  } catch (_) { /* позиция не критична */ }
}

export function loadPosition() {
  try {
    const raw = localStorage.getItem(POSITION_KEY);
    if (!raw) return { id: null, pos: 0, ts: 0 };
    return JSON.parse(raw);
  } catch (_) {
    return { id: null, pos: 0, ts: 0 };
  }
}

// ---- Экспорт / импорт ----
export function exportLibrary(state) {
  return JSON.stringify({
    app: 'srazu',
    version: STATE_VERSION,
    exportedAt: new Date().toISOString(),
    data: state,
  }, null, 2);
}

export function importLibrary(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch (_) { return { ok: false, error: 'Файл не является корректным JSON' }; }
  const data = parsed && typeof parsed === 'object' && parsed.app === 'srazu' ? parsed.data : parsed;
  if (!data || typeof data !== 'object') return { ok: false, error: 'В файле нет данных библиотеки' };
  // Требуем хотя бы одну значимую секцию
  const hasAny = ['likes', 'playlists', 'tracks', 'plays', 'settings'].some(
    (k) => data[k] != null && (typeof data[k] !== 'object' || Object.keys(data[k]).length > 0 || Array.isArray(data[k]))
  );
  if (!hasAny) return { ok: false, error: 'В файле нет ни лайков, ни плейлистов, ни настроек' };
  return { ok: true, state: migrate(data) };
}

// ---- Кэш API (отдельный ключ, лимит 60 записей) ----
const CACHE_LIMIT = 60;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 часов

export function cacheLoad() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch (_) { return {}; }
}

export function cacheGet(cache, key) {
  const entry = cache[key];
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) return null;
  return entry.data;
}

export function cachePut(cache, key, data) {
  cache[key] = { ts: Date.now(), data };
  const keys = Object.keys(cache);
  // Выкидываем сначала просроченные, потом самые старые
  if (keys.length > CACHE_LIMIT) {
    const now = Date.now();
    for (const k of keys) {
      if (keys.length <= CACHE_LIMIT) break;
      if (now - cache[k].ts > CACHE_TTL_MS) delete cache[k];
    }
    while (keys.length > CACHE_LIMIT) {
      const oldest = keys.reduce((a, b) => (cache[a].ts <= cache[b].ts ? a : b));
      delete cache[oldest];
      keys.splice(keys.indexOf(oldest), 1);
    }
  }
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (_) { /* кэш не критичен */ }
  return cache;
}

// ---- Вспомогательные операции с состоянием (используются и в тестах) ----
export function likeTrack(state, id) {
  if (state.likes[id]) delete state.likes[id];
  else state.likes[id] = Date.now();
  return !!state.likes[id];
}

export function registerPlay(state, id, listenedMs, expectedMs) {
  const p = (state.plays[id] = state.plays[id] || { count: 0, listened: 0, expected: 0, lastTs: 0, hardSkips: 0, hidden: false });
  p.count += 1;
  p.listened += Math.max(0, listenedMs | 0);
  p.expected += Math.max(1000, expectedMs | 0);
  p.lastTs = Date.now();
  const t = state.tracks[id];
  const prevRatio = expectedMs > 0 ? Math.min(1, Math.max(0, listenedMs / expectedMs)) : 1;
  if (prevRatio < 0.35 && !p.hidden) {
    const limit = t && t.kind === 'preview' ? 3 : 2;
    p.hardSkips = (p.hardSkips || 0) + 1;
    if (p.hardSkips >= limit) p.hidden = true;
  }
  // Автор: счётчик прослушиваний
  if (t) {
    const key = (t.artist || '').trim().toLowerCase();
    if (key) {
      const a = (state.artists[key] = state.artists[key] || { likes: 0, plays: 0, lastTs: 0 });
      a.plays += 1;
      a.lastTs = Date.now();
    }
  }
  return p;
}

export function likeBoostsAuthor(state, track) {
  if (!track) return;
  const key = (track.artist || '').trim().toLowerCase();
  if (!key) return;
  const a = (state.artists[key] = state.artists[key] || { likes: 0, plays: 0, lastTs: 0 });
  a.likes += 1;
  a.lastTs = Date.now();
}
