// playlists.js — чистая логика плейлистов. Без DOM: тестируется в Node.

export function createPlaylist(state, name, idGen = Math.random) {
  const clean = String(name || '').trim();
  if (!clean) return { ok: false, error: 'Название не может быть пустым' };
  if (clean.length > 60) return { ok: false, error: 'Название длиннее 60 символов' };
  const id = 'pl_' + Math.floor(idGen() * 1e12).toString(36) + '_' + Date.now().toString(36);
  state.playlists[id] = { id, name: clean, trackIds: [], createdAt: Date.now(), updatedAt: Date.now() };
  return { ok: true, id };
}

export function renamePlaylist(state, id, name) {
  const pl = state.playlists[id];
  if (!pl) return { ok: false, error: 'Плейлист не найден' };
  const clean = String(name || '').trim();
  if (!clean) return { ok: false, error: 'Название не может быть пустым' };
  if (clean.length > 60) return { ok: false, error: 'Название длиннее 60 символов' };
  pl.name = clean;
  pl.updatedAt = Date.now();
  return { ok: true };
}

export function deletePlaylist(state, id) {
  if (!state.playlists[id]) return { ok: false, error: 'Плейлист не найден' };
  delete state.playlists[id];
  return { ok: true };
}

export function addTrackToPlaylist(state, plId, trackId) {
  const pl = state.playlists[plId];
  if (!pl) return { ok: false, error: 'Плейлист не найден' };
  if (!trackId) return { ok: false, error: 'Не указан трек' };
  const was = pl.trackIds.includes(trackId);
  if (!was) {
    pl.trackIds.push(trackId);
    pl.updatedAt = Date.now();
  }
  return { ok: true, already: was };
}

export function removeTrackFromPlaylist(state, plId, trackId) {
  const pl = state.playlists[plId];
  if (!pl) return { ok: false, error: 'Плейлист не найден' };
  const idx = pl.trackIds.indexOf(trackId);
  if (idx === -1) return { ok: false, error: 'Трека нет в плейлисте' };
  pl.trackIds.splice(idx, 1);
  pl.updatedAt = Date.now();
  return { ok: true };
}

// Список треков плейлиста в порядке добавления; отсутствующие в каталоге пропускаем,
// но НЕ выкидываем из плейлиста (трек мог быть урезан при переполнении localStorage).
export function playlistTracks(state, plId) {
  const pl = state.playlists[plId];
  if (!pl) return [];
  return pl.trackIds.map((id) => state.tracks[id]).filter(Boolean);
}

// В каких плейлистах уже есть трек — для окна выбора.
export function playlistsContaining(state, trackId) {
  return Object.values(state.playlists)
    .filter((pl) => pl.trackIds.includes(trackId))
    .map((pl) => ({ id: pl.id, name: pl.name }));
}

export function sortedPlaylists(state) {
  return Object.values(state.playlists).sort((a, b) => b.updatedAt - a.updatedAt);
}
