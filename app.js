// app.js — связка: экраны, поиск, лайки, плейлисты, настройки, горячие клавиши.
import {
  loadState, saveState, savePosition, loadPosition, likeTrack, registerPlay,
  likeBoostsAuthor, exportLibrary, importLibrary, cacheLoad, cacheGet, cachePut,
  defaultSettings, trimCatalog,
} from './store.js';
import { searchAll, artistTracks } from './providers.js';
import { createPlayer } from './player.js';
import { buildForYou, buildLikes, buildDormant, selectableTracks, SEED_QUERIES } from './recommend.js';
import * as PL from './playlists.js';
import {
  esc, escAttr, toast, applyAppearance, fmtTime, trackRow, card, skeletons, emptyState,
  ACCENTS, ACCENT_ORDER, ACCENT_NAMES,
} from './ui.js';

let state = loadState();
state.settings = { ...defaultSettings(), ...(state.settings || {}) };

// ---------- Кэш поиска ----------
let searchCache = cacheLoad();
const cacheApi = {
  get: (k) => cacheGet(searchCache, k),
  put: (k, d) => { searchCache = cachePut(searchCache, k, d); },
};

// ---------- Плеер ----------
function createAudio() {
  const a = document.createElement('audio');
  a.preload = 'auto';
  document.body.appendChild(a);
  return a;
}

let pendingSeek = 0; // позиция для «Продолжить»

const player = createPlayer({
  createAudio,
  crossfade: state.settings.crossfade,
  autoplay: state.settings.autoplay,
  volume: 1,
  onTrackStart(track) {
    ensureTrack(track);
    renderNowPlaying(track);
    state.last = { id: track.id, pos: 0, ts: Date.now() };
    if (state.queue.ids.includes(track.id)) {
      state.queue.index = player.queueIndex();
    }
    if (pendingSeek > 0) {
      // Возобновление: если позиция у самого конца — начинаем сначала
      const dur = player.duration() || (track.durationMs || 0) / 1000;
      const pos = dur > 0 && dur - pendingSeek < 5 ? 0 : pendingSeek;
      if (pos > 0) player.seek(pos);
      pendingSeek = 0;
    }
    updateQueuePersist();
    saveState(state);
  },
  onProgress(track, pos, dur) {
    updateProgressUI(pos, dur);
    const now = Date.now();
    if (now - lastProgressSave > 4000) {
      lastProgressSave = now;
      savePosition(track.id, pos);
    }
  },
  onEnded(track) {
    // Дослушан целиком: положительный сигнал
    registerPlay(state, track.id, (track.durationMs || 0), (track.durationMs || 0));
    saveState(state);
    scheduleHomeRefresh();
  },
  onError(track, message, fatal) {
    toast(message, fatal ? 'error' : 'info');
    saveState(state);
  },
});

// ---------- Утилиты состояния ----------
function ensureTrack(track) {
  if (!state.tracks[track.id]) {
    state.tracks[track.id] = { ...track, addedTs: Date.now() };
  }
  return state.tracks[track.id];
}

function persist() {
  if (!saveState(state)) toast('Хранилище переполнено: часть каталога урезана, лайки сохранены', 'error');
}

// Диалоги: showModal может отсутствовать в старых окружениях — есть запасной путь
function openDialog(dlg) {
  if (!dlg) return;
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
}
function closeDialog(dlg) {
  if (!dlg) return;
  if (typeof dlg.close === 'function') dlg.close();
  else dlg.removeAttribute('open');
}

function registerCurrentPlay() {
  const t = player.currentTrack();
  if (!t) return;
  const pos = player.position();
  const dur = player.duration() || (t.durationMs || 0) / 1000;
  registerPlay(state, t.id, Math.round(pos * 1000), Math.round(dur * 1000));
  saveState(state);
}

// ---------- Навигация ----------
const screens = ['home', 'search', 'likes', 'playlists', 'settings'];
let currentScreen = 'home';
let playlistDetailId = null;

// Один упавший рендер не должен убивать навигацию: показываем ошибку, экран всё равно переключается
function safeCall(fn, where) {
  try { fn(); } catch (e) {
    console.error(e);
    toast('Ошибка отображения раздела «' + where + '»', 'error');
  }
}

function showScreen(name) {
  currentScreen = name;
  for (const s of screens) {
    const el = document.getElementById('screen-' + s);
    if (el) el.classList.toggle('hidden', s !== name && !(name === 'playlist-detail' && s === 'playlists'));
  }
  if (name === 'playlist-detail') {
    document.getElementById('screen-playlists').classList.remove('hidden');
    document.getElementById('screen-playlists').firstElementChild.classList.add('hidden');
  } else {
    const detail = document.getElementById('screen-playlist-detail');
    if (detail) detail.classList.add('hidden');
    const head = document.getElementById('screen-playlists').firstElementChild;
    if (head) head.classList.remove('hidden');
  }
  document.querySelectorAll('.tab').forEach((tab) => {
    tab.classList.toggle('tab--active', tab.dataset.nav === (name === 'playlist-detail' ? 'playlists' : name));
  });
  if (name === 'home') safeCall(renderHome, 'Главная');
  if (name === 'likes') safeCall(renderLikes, 'Любимое');
  if (name === 'playlists') safeCall(renderPlaylists, 'Плейлисты');
  if (name === 'settings') safeCall(renderSettings, 'Настройки');
  // фокус не должен застревать в строке поиска при уходе с экрана: иначе Esc и горячие клавиши «ломаются»
  if (name !== 'search' && searchInput && document.activeElement === searchInput) searchInput.blur();
}

// ---------- Теперь играет ----------
function renderNowPlaying(track) {
  const empty = document.getElementById('np-empty');
  const cardEl = document.getElementById('np-card');
  if (empty) empty.classList.add('hidden');
  if (cardEl) cardEl.classList.remove('hidden');
  const art = document.getElementById('np-art');
  if (art) {
    art.src = track.artwork || '';
    art.alt = 'Обложка: ' + track.title;
    art.onerror = () => { art.removeAttribute('src'); };
  }
  setText('np-title', track.title);
  setText('np-artist', track.artist);
  const badge = document.getElementById('np-badge');
  if (badge) badge.classList.toggle('hidden', track.kind !== 'preview');
  const srcBox = document.getElementById('np-source');
  const link = document.getElementById('np-source-link');
  if (srcBox && link) {
    if (track.pageUrl) {
      srcBox.classList.remove('hidden');
      link.href = track.pageUrl;
      link.textContent = track.kind === 'preview' ? 'целиком ↗' : 'источник ↗';
    } else {
      srcBox.classList.add('hidden');
    }
  }
  updateLikeButton(track.id);
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text; // textContent не допускает XSS
}

function updateProgressUI(pos, dur) {
  const seek = document.getElementById('np-seek');
  if (seek && document.activeElement !== seek && dur > 0) {
    seek.max = Math.round(dur);
    seek.value = Math.round(Math.min(pos, dur));
  }
  setText('np-time-cur', fmtTime(pos));
  setText('np-time-total', fmtTime(dur));
}

function updateLikeButton(id) {
  const btn = document.getElementById('btn-like');
  if (!btn) return;
  const liked = state.likes[id] != null;
  btn.setAttribute('aria-pressed', String(liked));
  btn.classList.toggle('track-btn--liked', liked);
}

// ---------- Воспроизведение ----------
function playList(tracks, index = 0, { seekPos = 0 } = {}) {
  const clean = (tracks || []).filter((t) => t && t.url);
  if (!clean.length) { toast('Нет доступных треков — попробуйте поиск', 'error'); return; }
  for (const t of clean) ensureTrack(t);
  pendingSeek = seekPos;
  player.setQueue(clean, index);
  player.playQueueAt(index);
  state.queue = { ids: clean.map((t) => t.id), index };
  const cur = clean[index];
  state.last = { id: cur.id, pos: seekPos || 0, ts: Date.now() };
  updateQueuePersist();
  persist();
}

function updateQueuePersist() {
  state.queue = { ids: player.queueIds(), index: player.queueIndex() };
}

// ---------- Главный экран ----------
let homeRefreshTimer = null;
function scheduleHomeRefresh() {
  if (homeRefreshTimer) clearTimeout(homeRefreshTimer);
  homeRefreshTimer = setTimeout(() => { if (currentScreen === 'home') renderHome(); }, 800);
}

function renderHome() {
  const box = document.getElementById('home-rows');
  const status = document.getElementById('home-status');
  if (!box) return;
  const rows = [];
  const forYou = buildForYou(state);
  const likes = buildLikes(state);
  const dormant = buildDormant(state);

  if (forYou.length) rows.push(rowHtml('Для вас', 'по вашим лайкам и привычкам', forYou, 'card'));
  if (likes.length) rows.push(rowHtml('Любимое', 'нажмите, чтобы вернуться', likes, 'card'));
  if (dormant.length) rows.push(rowHtml('Давно не слушал', 'заскучали по этому?', dormant, 'card'));

  const playlists = PL.sortedPlaylists(state);
  if (playlists.length) {
    rows.push(`
      <div class="row">
        <div class="row-head"><h2 class="row-title">Плейлисты</h2></div>
        <div class="pl-grid">${playlists.map(plItemHtml).join('')}</div>
      </div>`);
  }

  if (!rows.length) {
    box.innerHTML = '';
    if (status) {
      status.classList.remove('hidden');
      status.innerHTML = esc('Каталог пока пуст. Нажмите «Слушать» — соберём подборку из свободной музыки, или найдите своё через поиск.');
    }
    return;
  }
  if (status) status.classList.add('hidden');
  box.innerHTML = rows.join('');
}

function rowHtml(title, sub, tracks, mode) {
  const items = tracks.slice(0, 12).map((t) => (mode === 'card' ? card(t) : trackRow(t))).join('');
  return `
    <div class="row">
      <div class="row-head">
        <h2 class="row-title">${esc(title)}</h2>
        ${title === 'Любимое' ? '<button class="btn btn-small" data-open-likes type="button">Все →</button>' : ''}
      </div>
      <p class="row-sub">${esc(sub)}</p>
      <div class="cards">${items}</div>
    </div>`;
}

function plItemHtml(pl) {
  return `
    <button class="pl-item" data-open-pl="${escAttr(pl.id)}" type="button"
            aria-label="Открыть плейлист ${escAttr(pl.name)}">
      <div class="pl-item-name">${esc(pl.name)}</div>
      <div class="pl-item-count">${pl.trackIds.length} трек(ов) · ${esc(new Date(pl.updatedAt).toLocaleDateString('ru-RU'))}</div>
    </button>`;
}

// ---------- Первый запуск: «Слушать» и «Продолжить» ----------
let seedsRunning = false;

async function startWithSeeds() {
  if (seedsRunning) return;
  seedsRunning = true;
  const status = document.getElementById('home-status');
  if (status) { status.classList.remove('hidden'); status.textContent = 'Собираем первую подборку…'; }
  const collected = [];
  try {
    for (const q of SEED_QUERIES) {
      if (collected.length >= 10) break;
      try {
        const res = await searchWithCache(q);
        for (const t of res) {
          if (state.settings.showPreviews === false && t.kind === 'preview') continue;
          if (collected.length < 12) collected.push(t);
        }
      } catch (_) { /* один источник упал — берём следующий запрос */ }
    }
  } finally {
    seedsRunning = false;
  }
  if (!collected.length) {
    if (status) {
      status.innerHTML = esc('Не удалось загрузить каталог — проверьте соединение.') +
        ' <button class="btn" id="btn-retry-seeds">Повторить</button>';
      const retry = document.getElementById('btn-retry-seeds');
      if (retry) retry.addEventListener('click', startWithSeeds);
    }
    return;
  }
  if (status) status.classList.add('hidden');
  for (const t of collected) ensureTrack(t);
  playList(collected, 0);
  persist();
}

function continueLast() {
  const last = state.last;
  if (!last || !last.id) { startWithSeeds(); return; }
  const track = state.tracks[last.id];
  if (!track || !track.url) {
    toast('Прошлый трек недоступен — включаем «Для вас»');
    startWithSeeds();
    return;
  }
  const stored = loadPosition();
  let pos = stored && stored.id === last.id ? stored.pos || 0 : last.pos || 0;
  const dur = (track.durationMs || 0) / 1000;
  if (dur > 0 && dur - pos < 5) pos = 0; // у самого конца — сначала
  playList([track], 0, { seekPos: pos });
}

// ---------- Поиск (ввод всегда в верхней строке) ----------
const searchInput = document.getElementById('search-top');
let searchDebounce = null;
let searchToken = 0;
let searchFilter = 'all';

function searchWithCache(q) {
  const key = 'q:' + q.toLowerCase();
  const hit = cacheApi.get(key);
  if (hit) return Promise.resolve(hit);
  return searchAll(q, {});
}

async function runSearch(q) {
  const token = ++searchToken;
  const box = document.getElementById('search-results');
  const status = document.getElementById('search-status');
  if (!q.trim()) { box.innerHTML = ''; status.classList.add('hidden'); return; }
  if (!box.innerHTML || !box.dataset.q || box.dataset.q !== q) box.innerHTML = skeletons(4);
  status.classList.remove('hidden');
  status.textContent = 'Ищу в Openverse и iTunes…';
  try {
    const results = await searchWithCache(q);
    if (token !== searchToken) return; // пришёл более новый запрос
    let res = results;
    if (searchFilter === 'full') res = res.filter((t) => t.kind === 'full');
    if (searchFilter === 'preview') res = res.filter((t) => t.kind === 'preview');
    if (state.settings.showPreviews === false) res = res.filter((t) => t.kind !== 'preview');
    box.dataset.q = q;
    if (!res.length) {
      box.innerHTML = emptyState('Ничего не нашлось по запросу «' + q + '»');
    } else {
      for (const t of res) ensureTrack(t);
      persist();
      box.innerHTML = res.map((t) => trackRow(t, { liked: state.likes[t.id] != null })).join('');
    }
    status.classList.add('hidden');
  } catch (e) {
    if (token !== searchToken) return;
    box.innerHTML = '';
    status.innerHTML = esc('Поиск не удался: ' + (e && e.message ? e.message : 'сеть недоступна')) +
      ' <button class="btn" id="btn-retry-search">Повторить</button>';
    const retry = document.getElementById('btn-retry-search');
    if (retry) retry.addEventListener('click', () => runSearch(q));
  }
}

if (searchInput) {
  searchInput.addEventListener('input', () => {
    if (searchDebounce) clearTimeout(searchDebounce);
    const q = searchInput.value;
    if (currentScreen !== 'search') showScreen('search'); // набор сам открывает результаты
    searchDebounce = setTimeout(() => runSearch(q), 500);
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (searchDebounce) clearTimeout(searchDebounce);
      if (currentScreen !== 'search') showScreen('search');
      runSearch(searchInput.value);
    }
  });
}

document.querySelectorAll('.chip[data-filter]').forEach((chip) => {
  chip.addEventListener('click', () => {
    searchFilter = chip.dataset.filter;
    document.querySelectorAll('.chip[data-filter]').forEach((c) => {
      const active = c === chip;
      c.classList.toggle('chip--active', active);
      c.setAttribute('aria-selected', String(active));
    });
    if (searchInput && searchInput.value.trim()) runSearch(searchInput.value);
  });
});

// ---------- Лайки и подтягивание треков автора ----------
const authorFetch = new Set(); // чтобы не дёргать сеть за один лайк многократно

async function likeCurrent(trackId) {
  const track = state.tracks[trackId];
  if (!track) return;
  const nowLiked = likeTrack(state, trackId);
  if (nowLiked) {
    likeBoostsAuthor(state, track);
    toast('В «Любимом»: ' + track.title);
    const key = (track.artist || '').trim().toLowerCase();
    if (key && !authorFetch.has(key)) {
      authorFetch.add(key);
      const more = await artistTracks(track);
      let added = 0;
      for (const t of more) {
        if (t.id !== track.id && !state.tracks[t.id]) { state.tracks[t.id] = { ...t, addedTs: Date.now() }; added++; }
      }
      if (added) toast('Нашёл ещё ' + added + ' трек(ов) автора: ' + track.artist);
      persist();
      scheduleHomeRefresh();
    }
  } else {
    toast('Убрал из «Любимого»');
  }
  saveState(state);
  updateLikeButton(trackId);
  refreshLikeMarks();
  scheduleHomeRefresh();
}

function refreshLikeMarks() {
  document.querySelectorAll('[data-like]').forEach((el) => {
    const liked = state.likes[el.dataset.like] != null;
    el.classList.toggle('track-btn--liked', liked);
    el.setAttribute('aria-pressed', String(liked));
  });
}

// ---------- Экран «Любимое» ----------
function renderLikes() {
  const box = document.getElementById('likes-list');
  const status = document.getElementById('likes-status');
  if (!box) return;
  const likes = buildLikes(state);
  if (!likes.length) {
    box.innerHTML = '';
    if (status) {
      status.classList.remove('hidden');
      status.innerHTML = esc('Пока пусто. Ставьте лайк кнопкой ♥ или клавишей L во время прослушивания.');
    }
    return;
  }
  if (status) status.classList.add('hidden');
  box.innerHTML = likes.map((t) => trackRow(t, { liked: true })).join('');
}

// ---------- Плейлисты ----------
function renderPlaylists() {
  if (playlistDetailId) { renderPlaylistDetail(playlistDetailId); return; }
  const grid = document.getElementById('playlists-grid');
  const detail = document.getElementById('screen-playlist-detail');
  if (detail) detail.classList.add('hidden');
  if (!grid) return;
  const lists = PL.sortedPlaylists(state);
  grid.innerHTML = lists.length
    ? lists.map(plItemHtml).join('')
    : emptyState('Плейлистов ещё нет. Создайте первый кнопкой «＋ Новый».');
}

function renderPlaylistDetail(plId) {
  const pl = state.playlists[plId];
  const detail = document.getElementById('screen-playlist-detail');
  if (!pl || !detail) { showScreen('playlists'); return; }
  detail.classList.remove('hidden');
  setText('playlist-detail-name', pl.name);
  const box = document.getElementById('playlist-detail-list');
  const tracks = PL.playlistTracks(state, plId);
  box.innerHTML = tracks.length
    ? tracks.map((t) => trackRow(t, { liked: state.likes[t.id] != null })).join('')
    : emptyState('Плейлист пуст. Добавляйте треки кнопкой ＋.');
}

function openPlaylistPicker(trackId) {
  const dlg = document.getElementById('dlg-playlist-pick');
  const list = document.getElementById('dlg-playlist-list');
  const inside = new Set(PL.playlistsContaining(state, trackId).map((x) => x.id));
  const all = PL.sortedPlaylists(state);
  list.innerHTML = all.length
    ? all.map((pl) => `
        <button class="dlg-row" data-pick-pl="${escAttr(pl.id)}" type="button">
          <span>${esc(pl.name)}</span>
          ${inside.has(pl.id) ? '<span class="in-mark">уже есть</span>' : '<span class="in-mark" aria-hidden="true"></span>'}
        </button>`).join('')
    : '<div class="status">Плейлистов нет — создайте первый ниже</div>';
  list.dataset.track = trackId;
  closeDialog(dlg);
  openDialog(dlg);
}

// ---------- Настройки ----------
function renderSettings() {
  const s = state.settings;
  document.querySelectorAll('#settings-form input[name="theme"]').forEach((r) => { r.checked = r.value === s.theme; });
  document.getElementById('set-crossfade-on').checked = s.crossfade > 0;
  const cf = document.getElementById('set-crossfade');
  cf.value = s.crossfade;
  cf.disabled = s.crossfade === 0;
  setText('crossfade-value', s.crossfade + ' с');
  document.getElementById('set-autoplay').checked = s.autoplay;
  document.getElementById('set-previews').checked = s.showPreviews;
  document.getElementById('set-animations').checked = s.animations;
  renderAccentPicker();
  renderSegmented('radius-picker', [['small', 'Малые'], ['medium', 'Средние'], ['large', 'Крупные']], s.radius);
  renderSegmented('font-picker', [['small', 'Меньше'], ['medium', 'Стандарт'], ['large', 'Больше']], s.fontSize);
}

function renderAccentPicker() {
  const box = document.getElementById('accent-picker');
  box.innerHTML = ACCENT_ORDER.map((key) => `
    <button class="accent-dot" data-accent="${key}" aria-pressed="${state.settings.accent === key}"
            style="background:${ACCENTS[key]}" title="${esc(ACCENT_NAMES[key])}"
            aria-label="Акцент ${esc(ACCENT_NAMES[key])}" type="button"></button>`).join('');
}

function renderSegmented(id, options, active) {
  const box = document.getElementById(id);
  if (!box) return;
  box.innerHTML = options.map(([val, label]) =>
    `<button class="seg-btn" data-seg="${val}" aria-pressed="${active === val}" type="button">${esc(label)}</button>`
  ).join('');
}

function applySettings(patch) {
  state.settings = { ...state.settings, ...patch };
  applyAppearance(state.settings);
  if (patch.crossfade !== undefined) player.setCrossfade(patch.crossfade);
  if (patch.autoplay !== undefined) player.setAutoplay(patch.autoplay);
  saveState(state);
}

// ---------- Экспорт / импорт ----------
function doExport() {
  try {
    const blob = new Blob([exportLibrary(state)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'srazu-library-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('Библиотека сохранена в JSON');
  } catch (_) {
    toast('Экспорт недоступен в этом окружении', 'error');
  }
}

function doImport(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const res = importLibrary(String(reader.result));
    if (!res.ok) { toast(res.error, 'error'); return; }
    res.state.settings = { ...defaultSettings(), ...(res.state.settings || {}) };
    state = res.state;
    saveState(state);
    applyAppearance(state.settings);
    player.setCrossfade(state.settings.crossfade);
    player.setAutoplay(state.settings.autoplay);
    renderSettings();
    renderHome();
    toast('Библиотека импортирована');
  };
  reader.onerror = () => toast('Не удалось прочитать файл', 'error');
  reader.readAsText(file);
}

// ---------- Делегирование кликов ----------
document.addEventListener('click', (e) => {
  const t = e.target;

  // like / add внутри строк трека — сначала частные обработчики
  const likeEl = t.closest('[data-like]');
  if (likeEl) { e.stopPropagation(); likeCurrent(likeEl.dataset.like); return; }
  const addEl = t.closest('[data-add]');
  if (addEl) { e.stopPropagation(); openPlaylistPicker(addEl.dataset.add); return; }
  const pickEl = t.closest('[data-pick-pl]');
  if (pickEl) {
    const plId = pickEl.dataset.pickPl;
    const trackId = document.getElementById('dlg-playlist-list').dataset.track;
    const res = PL.addTrackToPlaylist(state, plId, trackId);
    toast(res.ok ? (res.already ? 'Уже в этом плейлисте' : 'Добавлено в плейлист') : res.error, res.ok ? 'info' : 'error');
    closeDialog(document.getElementById('dlg-playlist-pick'));
    saveState(state);
    scheduleHomeRefresh();
    return;
  }

  const playEl = t.closest('[data-play]');
  if (playEl) {
    const id = playEl.dataset.play;
    const track = state.tracks[id];
    if (!track) return;
    // Контекст очереди: список, из которого кликнули
    const rowEl = playEl.closest('.track-list');
    let context = null;
    if (rowEl && rowEl.id === 'playlist-detail-list' && playlistDetailId) {
      context = PL.playlistTracks(state, playlistDetailId);
    } else if (rowEl) {
      context = [...rowEl.querySelectorAll('[data-play]')]
        .map((el) => state.tracks[el.dataset.play]).filter(Boolean);
    }
    if (player.currentTrack() && player.currentTrack().id === id) { player.togglePause(); return; }
    registerCurrentPlay();
    if (context && context.length) playList(context, Math.max(0, context.findIndex((x) => x.id === id)));
    else playList([track], 0);
    return;
  }

  const openPl = t.closest('[data-open-pl]');
  if (openPl) {
    playlistDetailId = openPl.dataset.openPl;
    renderPlaylistDetail(playlistDetailId);
    return;
  }
  if (t.closest('[data-back-to-playlists]')) { playlistDetailId = null; renderPlaylists(); return; }

  const openLikes = t.closest('[data-open-likes]');
  if (openLikes) { showScreen('likes'); return; }
  if (t.closest('[data-back]')) { showScreen('home'); return; }

  const accent = t.closest('.accent-dot');
  if (accent) { applySettings({ accent: accent.dataset.accent }); renderAccentPicker(); return; }
  const seg = t.closest('.seg-btn');
  if (seg) {
    const box = seg.closest('.segmented');
    const key = box.id === 'radius-picker' ? 'radius' : 'fontSize';
    applySettings({ [key]: seg.dataset.seg });
    renderSegmented(box.id, box.id === 'radius-picker'
      ? [['small', 'Малые'], ['medium', 'Средние'], ['large', 'Крупные']]
      : [['small', 'Меньше'], ['medium', 'Стандарт'], ['large', 'Больше']], seg.dataset.seg);
    return;
  }
}, true);

document.addEventListener('keydown', (e) => {
  const inField = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement && document.activeElement.tagName);
  if (e.key === 'Escape') {
    document.querySelectorAll('dialog[open]').forEach((d) => closeDialog(d));
    if (document.activeElement === searchInput) {
      if (searchInput.value) { searchInput.value = ''; runSearch(''); } // Esc в поиске — очистить запрос
      else searchInput.blur();
      return;
    }
    if (currentScreen !== 'home') showScreen('home');
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); showScreen('search'); if (searchInput) searchInput.focus(); return; }
  if (inField) return;
  if (e.code === 'Space') { e.preventDefault(); player.togglePause(); return; }
  if (e.shiftKey && e.key === 'ArrowRight') { registerCurrentPlay(); player.next(true); return; }
  if (e.shiftKey && e.key === 'ArrowLeft') { player.prev(); return; }
  if (e.key.toLowerCase() === 'l') {
    const t = player.currentTrack();
    if (t) likeCurrent(t.id);
  }
});

// ---------- Кнопки плеера и героев ----------
function bind(id, fn, ev = 'click') {
  const el = document.getElementById(id);
  if (el) el.addEventListener(ev, fn); // проверка по id перед обращением
}

bind('btn-listen', () => {
  if (Object.keys(state.tracks).length >= 5) {
    const forYou = buildForYou(state);
    if (forYou.length >= 3) { playList(forYou, 0); return; }
  }
  startWithSeeds();
});
bind('btn-continue', () => continueLast());
bind('btn-play', () => player.togglePause());
bind('btn-next', () => { registerCurrentPlay(); player.next(true); });
bind('btn-prev', () => player.prev());
bind('btn-like', () => { const t = player.currentTrack(); if (t) likeCurrent(t.id); });
bind('btn-add-playlist', () => { const t = player.currentTrack(); if (t) openPlaylistPicker(t.id); });
bind('btn-shuffle', () => {
  player.setShuffle(!player.shuffle);
  const btn = document.getElementById('btn-shuffle');
  if (btn) btn.setAttribute('aria-pressed', String(player.shuffle));
});
bind('btn-repeat', () => {
  player.toggleRepeat();
  const btn = document.getElementById('btn-repeat');
  if (btn) btn.setAttribute('aria-pressed', String(player.repeat !== 'off'));
});
bind('np-seek', (e) => player.seek(Number(e.target.value)), 'input');
bind('np-volume', (e) => player.setVolume(Number(e.target.value) / 100), 'input');
bind('btn-settings', () => showScreen('settings'));
bind('btn-new-playlist', () => {
  const dlg = document.getElementById('dlg-rename');
  const input = document.getElementById('rename-input');
  input.value = '';
  input.dataset.mode = 'create';
  openDialog(dlg);
  input.focus();
});
bind('btn-playlist-rename', () => {
  if (!playlistDetailId) return;
  const dlg = document.getElementById('dlg-rename');
  const input = document.getElementById('rename-input');
  input.value = (state.playlists[playlistDetailId] || {}).name || '';
  input.dataset.mode = 'rename';
  openDialog(dlg);
  input.focus();
});
bind('btn-playlist-delete', () => {
  if (!playlistDetailId) return;
  const res = PL.deletePlaylist(state, playlistDetailId);
  if (!res.ok) { toast(res.error, 'error'); return; }
  playlistDetailId = null;
  saveState(state);
  renderPlaylists();
  toast('Плейлист удалён');
});
bind('btn-playlist-play', () => {
  const tracks = PL.playlistTracks(state, playlistDetailId).filter((t) => t && t.url);
  if (!tracks.length) { toast('Плейлист пуст', 'error'); return; }
  playList(tracks, 0);
});
bind('btn-export', () => doExport());
bind('btn-import', () => document.getElementById('import-file').click());
document.getElementById('import-file').addEventListener('change', (e) => {
  if (e.target.files && e.target.files[0]) doImport(e.target.files[0]);
});

document.getElementById('settings-form').addEventListener('change', (e) => {
  const el = e.target;
  if (el.name === 'theme') applySettings({ theme: el.value });
  if (el.id === 'set-crossfade-on') {
    const range = document.getElementById('set-crossfade');
    range.disabled = !el.checked;
    applySettings({ crossfade: el.checked ? Math.max(1, Number(range.value) || 3) : 0 });
    setText('crossfade-value', state.settings.crossfade + ' с');
  }
  if (el.id === 'set-crossfade') {
    applySettings({ crossfade: Number(el.value) });
    setText('crossfade-value', el.value + ' с');
  }
  if (el.id === 'set-autoplay') applySettings({ autoplay: el.checked });
  if (el.id === 'set-previews') applySettings({ showPreviews: el.checked });
  if (el.id === 'set-animations') applySettings({ animations: el.checked });
});

document.getElementById('form-rename').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('rename-input');
  if (input.dataset.mode === 'create') {
    const res = PL.createPlaylist(state, input.value);
    if (!res.ok) { toast(res.error, 'error'); return; }
    const trackId = document.getElementById('dlg-playlist-list').dataset.track;
    if (trackId) PL.addTrackToPlaylist(state, res.id, trackId);
    closeDialog(document.getElementById('dlg-playlist-pick'));
    toast('Плейлист создан');
    if (currentScreen === 'playlists') renderPlaylists();
    scheduleHomeRefresh();
  } else if (playlistDetailId) {
    const res = PL.renamePlaylist(state, playlistDetailId, input.value);
    if (!res.ok) { toast(res.error, 'error'); return; }
    renderPlaylistDetail(playlistDetailId);
    toast('Переименовано');
  }
  saveState(state);
  closeDialog(document.getElementById('dlg-rename'));
});

document.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', () => closeDialog(btn.closest('dialog'))));

// Таббар: делегирование на самом меню — клики по иконке, подписи и самому краю работают одинаково
const tabbar = document.querySelector('.tabbar');
if (tabbar) {
  tabbar.addEventListener('click', (e) => {
    const tab = e.target.closest('.tab[data-nav]');
    if (!tab) return;
    const nav = tab.dataset.nav;
    if (nav === 'playlists') playlistDetailId = null;
    showScreen(nav);
    if (nav === 'search' && searchInput) { searchInput.focus(); searchInput.select(); }
  });
}

// ---------- Старт ----------
player.onStateChange = () => {
  const playing = player.isPlaying();
  const btn = document.getElementById('btn-play');
  if (btn) {
    btn.textContent = playing ? '⏸' : '▶';
    btn.setAttribute('aria-label', playing ? 'Пауза' : 'Воспроизведение');
  }
  document.body.classList.toggle('is-playing', playing);
};
player.onStateChange();

// Эквалайзер-визуализация в плеере: бары со смещёнными фазами (чистый CSS)
const viz = document.getElementById('np-viz');
if (viz) {
  viz.innerHTML = Array.from({ length: 14 }, (_, i) =>
    `<i style="animation-delay:${(-(i * 0.09)).toFixed(2)}s;animation-duration:${(0.8 + (i % 5) * 0.13).toFixed(2)}s"></i>`
  ).join('');
}

const pos = loadPosition();
const lastBtn = document.getElementById('btn-continue');
if (lastBtn && pos.id && state.tracks[pos.id] && (state.likes[pos.id] != null || state.plays[pos.id])) {
  lastBtn.classList.remove('hidden');
}

applyAppearance(state.settings);
showScreen('home');
window.__srazuReady = true; // для диагностики загрузки (баннер boot-error)
