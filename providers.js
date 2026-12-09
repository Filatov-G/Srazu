// providers.js — легальные источники музыки: Openverse (полные треки CC) и iTunes (превью 30 с).
// Кэш, таймауты, троттлинг, дедупликация. Никакого DOM — чистая логика, тестируемая в Node.

export const FETCH_TIMEOUT_MS = 13000;
const OPENVERSE_THROTTLE_MS = 300;

// ---- fetch с таймаутом и отменой ----
export async function fetchJSON(url, { timeout = FETCH_TIMEOUT_MS, signal } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeout);
  if (signal) signal.addEventListener('abort', () => ctrl.abort(signal.reason), { once: true });
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---- Нормализация и дедупликация ----
export function normStr(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
export function dedupeKey(title, artist) {
  return normStr(title) + '|' + normStr(artist);
}

export function isOpenverseResult(item) {
  if (!item || item.provider === 'freesound') return false; // звуковые эффекты — прочь
  if (item.category && item.category !== 'music') return false;
  if (typeof item.duration !== 'number') return true;       // неизвестная длительность — не отбрасываем
  return item.duration >= 30000;                            // короче 30 с — не музыка
}

// Openverse: ПОЛНЫЙ трек (CC-лицензия)
export function normalizeOpenverse(item) {
  return {
    id: 'ov_' + item.id,
    title: item.title || 'Без названия',
    artist: item.creator || 'Неизвестный автор',
    album: '',
    source: 'openverse',
    kind: 'full',
    url: item.url,
    durationMs: typeof item.duration === 'number' ? item.duration : null,
    artwork: item.thumbnail || '',
    pageUrl: item.foreign_landing_url || '',
    license: item.license || '',
    licenseUrl: item.license_url || '',
    provider: item.provider,
    genres: item.genres || [],
    tags: item.tags || [],
  };
}

// iTunes: ПРЕВЬЮ 30 секунд
export function normalizeItunes(item) {
  return {
    id: 'it_' + item.trackId,
    title: item.trackName || 'Без названия',
    artist: item.artistName || 'Неизвестный автор',
    album: item.collectionName || '',
    source: 'itunes',
    kind: 'preview',
    url: item.previewUrl,
    durationMs: item.trackTimeMillis || null,
    artwork: (item.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
    pageUrl: item.trackViewUrl || '',
    license: '',
    licenseUrl: '',
    provider: 'itunes',
    genres: item.primaryGenreName ? [item.primaryGenreName] : [],
    tags: [],
    artistId: item.artistId || null,
  };
}

// Объединение и дедупликация: полный трек важнее превью с тем же названием и автором.
// Сортировка по релевантности: точное совпадение автора — выше.
export function mergeResults(lists, query) {
  const byKey = new Map();
  for (const list of lists) {
    for (const t of list) {
      if (!t || !t.url) continue;
      const key = dedupeKey(t.title, t.artist);
      const existing = byKey.get(key);
      if (!existing) { byKey.set(key, t); continue; }
      const winner = pickBetter(existing, t);
      byKey.set(key, winner);
    }
  }
  const q = normStr(query);
  const qWords = q.split(/\s+/).filter(Boolean);
  return [...byKey.values()].sort((a, b) => relevance(b, qWords) - relevance(a, qWords));
}

function pickBetter(a, b) {
  if (a.kind === b.kind) return a;
  return a.kind === 'full' ? a : b; // полный трек побеждает превью
}

function relevance(t, qWords) {
  let score = 0;
  const artist = normStr(t.artist);
  const title = normStr(t.title);
  const artistWords = new Set(artist.split(/\s+/).filter(Boolean));
  for (const w of qWords) {
    if (artistWords.has(w)) score += 3;                    // точное совпадение автора
    else if (artist.includes(w)) score += 2;
    if (title.includes(w)) score += 1;
  }
  if (t.kind === 'full') score += 0.5;
  return score;
}

// ---- Троттлинг Openverse: не чаще одного запроса в 300 мс ----
let lastOpenverseCall = 0;
export async function openverseThrottle() {
  const wait = OPENVERSE_THROTTLE_MS - (Date.now() - lastOpenverseCall);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastOpenverseCall = Date.now();
}

// ---- Каталоги ----
export async function searchOpenverse(query, { fetchJSON: fetcher = fetchJSON, throttle = openverseThrottle } = {}) {
  const url = 'https://api.openverse.org/v1/audio/?q=' + encodeURIComponent(query) +
    '&page_size=20&page=1&category=music';
  await throttle();
  const data = await fetcher(url);
  return (data.results || []).filter(isOpenverseResult).map(normalizeOpenverse).filter((t) => t.url);
}

export async function searchItunes(query, { fetchJSON: fetcher = fetchJSON } = {}) {
  const url = 'https://itunes.apple.com/search?term=' + encodeURIComponent(query) +
    '&media=music&entity=song&limit=20';
  const data = await fetcher(url);
  return (data.results || [])
    .filter((r) => r.kind === 'song' && r.previewUrl)
    .map(normalizeItunes);
}

// Поиск сразу в двух каталогах; один может упасть — вернём второй.
export async function searchAll(query, opts = {}) {
  const results = await Promise.allSettled([
    searchOpenverse(query, opts),
    searchItunes(query, opts),
  ]);
  const lists = [];
  let errors = [];
  for (const r of results) {
    if (r.status === 'fulfilled') lists.push(r.value);
    else errors.push(r.reason);
  }
  if (lists.length === 0 && errors.length) throw errors[0];
  return mergeResults(lists, query);
}

// Треки автора: iTunes lookup по artistId, иначе поиск по имени автора.
export async function artistTracks(track, opts = {}) {
  if (!track) return [];
  try {
    if (track.source === 'itunes' && track.artistId) {
      const url = 'https://itunes.apple.com/lookup?id=' + encodeURIComponent(track.artistId) +
        '&entity=song&limit=15';
      const data = await opts.fetchJSON ? await opts.fetchJSON(url) : await fetchJSON(url);
      return (data.results || [])
        .filter((r) => r.kind === 'song' && r.previewUrl && r.wrapperType === 'track')
        .map(normalizeItunes);
    }
    return await searchAll(track.artist, opts);
  } catch (_) {
    return [];
  }
}

// ---- Кэш-обёртка (кэш передаётся снаружи — его хранит store) ----
export function cached(cacheApi, key, fn) {
  return async (...args) => {
    const k = key(...args);
    const hit = cacheApi.get(k);
    if (hit) return hit;
    const data = await fn(...args);
    cacheApi.put(k, data);
    return data;
  };
}
