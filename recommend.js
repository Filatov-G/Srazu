// recommend.js — чистая логика оценок и подборок. Без DOM и без сети: тестируется в Node.

const DAY_MS = 24 * 60 * 60 * 1000;

// Детерминированный разброс 0…0.5 — подборка не должна быть одинаковой каждый день,
// но и не должна прыгать между обновлениями: зависит от id и дня.
export function jitter(id, now = Date.now()) {
  const day = Math.floor(now / DAY_MS);
  let h = 5381;
  const str = id + ':' + day;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return (h % 500) / 1000;
}

function completionRatio(play) {
  if (!play || !play.expected) return 0;
  return Math.min(1, play.listened / play.expected);
}

function freqScore(play) {
  if (!play || !play.count) return 0;
  return Math.min(2, Math.log2(1 + play.count) * 0.9);
}

function skipPenalty(play) {
  if (!play || !play.hardSkips) return 0;
  return Math.min(3, play.hardSkips * 1.5);
}

function recencyPenalty(play, now) {
  if (!play || !play.lastTs) return 0;
  const hours = (now - play.lastTs) / (60 * 60 * 1000);
  return hours < 2 ? 1.1 : hours < 8 ? 0.6 : 0;
}

function queryBonus(track, queries) {
  if (!track || !queries || !queries.length) return 0;
  const title = (track.title || '').toLowerCase();
  const artist = (track.artist || '').toLowerCase();
  let best = 0;
  queries.slice(0, 8).forEach((q, i) => {
    const s = (q.q || '').toLowerCase().trim();
    if (!s) return;
    let bonus = 0;
    if (artist.includes(s) || s.includes(artist)) bonus += 1;
    if (title.includes(s)) bonus += 0.5;
    if (bonus) bonus *= 1 - i * 0.1; // более свежие запросы весят больше
    best = Math.max(best, bonus);
  });
  return Math.min(1.5, best);
}

// Оценка трека для подборки «Для вас».
export function scoreTrack(track, state, now = Date.now()) {
  if (!track) return 0;
  const like = state.likes[track.id] != null ? 4.5 : 0;
  const artistKey = (track.artist || '').trim().toLowerCase();
  const artistStat = state.artists[artistKey];
  const artistLike = artistStat && artistStat.likes > 0 ? 2.2 : 0;
  const play = state.plays[track.id];
  const comp = completionRatio(play) * 1.3;
  const freq = freqScore(play);
  const lastLikeTs = state.likes[track.id] || 0;
  const likedLongAgo = like && play && now - play.lastTs > 3 * DAY_MS ? 1.8 : 0;
  const qBonus = queryBonus(track, state.queries);
  const skips = -skipPenalty(play);
  const recent = -recencyPenalty(play, now);
  const spread = jitter(track.id, now);
  return like + artistLike + comp + freq + likedLongAgo + qBonus + skips + recent + spread;
}

// Трек скрыт из подборок? Правила: полный — 2 пропуска с долей < 35 %, превью — 3 пропуска < 20 %.
// Лайк возвращает трек. Неизвестная длительность — никогда не скрываем.
export function isHidden(track, state) {
  if (!track) return false;
  if (state.likes[track.id] != null) return false;
  if (track.durationMs == null) return false; // неизвестная длительность — не скрывать
  const play = state.plays[track.id];
  if (!play || !play.hidden) return false;
  return true;
}

export function visibleTracks(state, tracks, now = Date.now()) {
  return tracks.filter((t) => !isHidden(t, state, now));
}

// Отбор треков, доступных подборкам (учёт настройки «показывать превью»).
export function selectableTracks(state, now = Date.now()) {
  const all = Object.values(state.tracks || {});
  const allowPreview = !state.settings || state.settings.showPreviews !== false;
  return all.filter((t) => t && t.url && (t.kind !== 'preview' || allowPreview) && !isHidden(t, state, now));
}

// Подборка: сортировка по оценке, не больше двух треков одного автора,
// если вышло короче 5 — добираем остатками (включая второй трек автора).
export function buildForYou(state, now = Date.now(), limit = 12) {
  const pool = selectableTracks(state, now);
  const scored = pool
    .map((t) => ({ t, s: scoreTrack(t, state, now) }))
    .sort((a, b) => b.s - a.s);
  const picked = [];
  const perArtist = new Map();
  for (const { t } of scored) {
    if (picked.length >= limit) break;
    const key = (t.artist || '').trim().toLowerCase();
    const n = perArtist.get(key) || 0;
    if (n >= 2) continue;
    perArtist.set(key, n + 1);
    picked.push(t);
  }
  if (picked.length < 5) {
    // Добираем остатками, сохраняя лимит двух треков автора
    const chosen = new Set(picked.map((t) => t.id));
    for (const { t } of scored) {
      if (picked.length >= 5) break;
      const key = (t.artist || '').trim().toLowerCase();
      const n = perArtist.get(key) || 0;
      if (chosen.has(t.id) || n >= 2) continue;
      perArtist.set(key, n + 1);
      chosen.add(t.id);
      picked.push(t);
    }
    // Каталога всё ещё мало — добираем чем есть (лимит автора уже не сдержит)
    for (const { t } of scored) {
      if (picked.length >= limit) break;
      if (!chosen.has(t.id)) picked.push(t);
    }
  }
  return picked;
}

// «Любимое» — лайки, свежие выше.
export function buildLikes(state) {
  return Object.entries(state.likes)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => state.tracks[id])
    .filter(Boolean);
}

// «Давно не слушал» — лайки, к которым давно не возвращались; новички — треки, которые слушали давно.
export function buildDormant(state, now = Date.now(), limit = 12) {
  const items = [];
  for (const id of Object.keys(state.likes)) {
    const t = state.tracks[id];
    if (!t || isHidden(t, state, now)) continue;
    const play = state.plays[id];
    const lastTs = play ? play.lastTs : 0;
    items.push({ t, lastTs });
  }
  items.sort((a, b) => a.lastTs - b.lastTs); // чем дольше не звучал — тем выше
  return items.slice(0, limit).map((x) => x.t);
}

// Подборка по одному автору (после лайка — подтянуть ещё его треки).
export function buildArtistPicks(state, artist, candidates, now = Date.now(), limit = 6) {
  const key = (artist || '').trim().toLowerCase();
  return candidates
    .filter((t) => (t.artist || '').trim().toLowerCase() === key && t.kind !== 'preview')
    .map((t) => ({ t, s: scoreTrack(t, state, now) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, limit)
    .map((x) => x.t);
}

// Стартовая подборка для нового пользователя: сид-запросы дают первые треки.
export const SEED_QUERIES = ['lofi beats', 'acoustic morning', 'jazz piano', 'ambient relax', 'indie folk'];

// Форматирование длительности для UI — тоже чистая функция.
export function formatDuration(ms) {
  if (ms == null) return '—:—';
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ':' + String(s).padStart(2, '0');
}
