// tests/run.js — тесты чистой логики без зависимостей. Запуск: node tests/run.js
import assert from 'assert';

import * as store from '../js/store.js';
import * as rec from '../js/recommend.js';
import * as pl from '../js/playlists.js';
import * as providers from '../js/providers.js';
import { createPlayer } from '../js/player.js';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok  ' + name); }
  catch (e) { failed++; console.error('FAIL ' + name + '\n    ' + (e && e.message)); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeAudioFactory() {
  let n = 0;
  return function FakeAudio() {
    const el = {
      _n: n++, src: '', volume: 1, currentTime: 0, duration: 100, paused: true, preload: 'auto',
      _listeners: {},
      addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); },
      removeEventListener() {},
      play() { this.paused = false; return Promise.resolve(); },
      pause() { this.paused = true; },
      fire(type, ev = {}) {
        ev.target = this;
        for (const fn of this._listeners[type] || []) fn(ev);
      },
    };
    return el;
  };
}

const T = (id, artist, extra = {}) => ({ id, url: 'u:' + id, title: 'T' + id, artist, kind: 'full', durationMs: 100000, ...extra });

await test('store: миграция создаёт недостающие секции', () => {
  const s = store.migrate({ version: 1 });
  assert(s.tracks && s.likes && s.plays && s.artists && s.playlists && s.queries && s.queue && s.last);
  assert(s.settings.theme === 'dark');
});

await test('store: registerPlay — полный трек скрывается после 2 пропусков < 35 %', () => {
  const s = store.defaultState();
  s.tracks.t1 = T('t1', 'A', { durationMs: 200000 });
  store.registerPlay(s, 't1', 10000, 200000);
  assert(!s.plays.t1.hidden);
  store.registerPlay(s, 't1', 20000, 200000);
  assert(s.plays.t1.hidden, 'должен скрыться после второго пропуска');
});

await test('store: превью скрывается мягче — 3 пропуска < 20 %', () => {
  const s = store.defaultState();
  s.tracks.p1 = T('p1', 'B', { kind: 'preview', durationMs: 30000 });
  store.registerPlay(s, 'p1', 5000, 30000);
  store.registerPlay(s, 'p1', 5000, 30000);
  assert(!s.plays.p1.hidden);
  store.registerPlay(s, 'p1', 5000, 30000);
  assert(s.plays.p1.hidden);
});

await test('store: лайк возвращает скрытый трек', () => {
  const s = store.defaultState();
  s.tracks.t2 = T('t2', 'A');
  store.registerPlay(s, 't2', 1000, 100000);
  store.registerPlay(s, 't2', 1000, 100000);
  assert(rec.isHidden(s.tracks.t2, s));
  store.likeTrack(s, 't2');
  assert(!rec.isHidden(s.tracks.t2, s));
});

await test('store: трек с неизвестной длительностью не скрывается', () => {
  const s = store.defaultState();
  s.tracks.u1 = T('u1', 'C', { durationMs: null });
  for (let i = 0; i < 5; i++) store.registerPlay(s, 'u1', 0, 0);
  assert(!rec.isHidden(s.tracks.u1, s));
});

await test('store: переполнение не удаляет лайки (trimCatalog сохраняет лайкнутое)', () => {
  const s = store.defaultState();
  s.tracks.k1 = T('k1', 'A');
  s.tracks.k2 = T('k2', 'A');
  store.likeTrack(s, 'k1');
  const trimmed = store.trimCatalog(s, 0); // даже при нулевой вероятности лайки остаются
  assert(trimmed.likes.k1 != null && trimmed.tracks.k1, 'лайкнутый трек сохранён');
  assert(trimmed.tracks.k2 == null, 'нелайкнутый может быть урезан');
});

await test('recommend: лайк сильнее частоты прослушиваний', () => {
  const s = store.defaultState();
  s.tracks.a = T('a', 'X');
  s.tracks.b = T('b', 'Y');
  for (let i = 0; i < 3; i++) store.registerPlay(s, 'b', 100000, 100000);
  store.likeTrack(s, 'a');
  assert(rec.scoreTrack(s.tracks.a, s) > rec.scoreTrack(s.tracks.b, s));
});

await test('recommend: подборка не больше двух треков одного автора', () => {
  const s = store.defaultState();
  for (let i = 0; i < 8; i++) s.tracks['x' + i] = T('x' + i, 'Same');
  for (let i = 0; i < 4; i++) s.tracks['o' + i] = T('o' + i, 'Other' + i);
  const list = rec.buildForYou(s);
  const same = list.filter((t) => t.artist === 'Same').length;
  assert(same <= 2, 'got ' + same);
  assert(list.length >= 5, 'достаточно каталога — добор не ломает лимит: ' + list.length);
});

await test('recommend: короткая подборка добирается остатками', () => {
  const s = store.defaultState();
  for (let i = 0; i < 4; i++) s.tracks['a' + i] = T('a' + i, 'A');
  s.tracks['b1'] = T('b1', 'B');
  s.tracks['b2'] = T('b2', 'B');
  const list = rec.buildForYou(s);
  assert(list.length >= 5, 'got ' + list.length);
});

await test('recommend: пропущенный в начале трек исчезает из «Для вас», но остаётся в каталоге', () => {
  const s = store.defaultState();
  s.tracks.z = T('z', 'Z', { durationMs: 200000 });
  s.tracks.g = T('g', 'G');
  store.registerPlay(s, 'z', 5000, 200000);
  store.registerPlay(s, 'z', 5000, 200000);
  const forYou = rec.buildForYou(s);
  assert(!forYou.find((t) => t.id === 'z'));
  assert(s.tracks.z, 'трек остаётся в каталоге для поиска');
});

await test('recommend: отключённые превью не попадают в подборки', () => {
  const s = store.defaultState();
  s.settings.showPreviews = false;
  s.tracks.pv = T('pv', 'P', { kind: 'preview' });
  s.tracks.fl = T('fl', 'F');
  const list = rec.buildForYou(s);
  assert(!list.find((t) => t.kind === 'preview'));
});

await test('recommend: лайк автора поднимает его другие треки', () => {
  const s = store.defaultState();
  s.tracks.m1 = T('m1', 'Мияги');
  s.tracks.m2 = T('m2', 'Мияги');
  s.tracks.n1 = T('n1', 'Другой');
  store.likeTrack(s, 'm1');
  store.likeBoostsAuthor(s, s.tracks.m1);
  assert(rec.scoreTrack(s.tracks.m2, s) > rec.scoreTrack(s.tracks.n1, s));
});

await test('recommend: совпадение с недавним запросом даёт бонус', () => {
  const s = store.defaultState();
  s.queries = [{ q: 'lofi', ts: Date.now() }];
  s.tracks.q1 = T('q1', 'Lofi Artist', { title: 'Lofi Track' });
  s.tracks.q2 = T('q2', 'Другой', { title: 'Иное' });
  assert(rec.scoreTrack(s.tracks.q1, s) > rec.scoreTrack(s.tracks.q2, s));
});

await test('recommend: разброс детерминирован и ограничен 0…0.5', () => {
  const j1 = rec.jitter('abc');
  assert(j1 >= 0 && j1 <= 0.5);
  assert(j1 === rec.jitter('abc'), 'одинаковый в течение дня');
});

await test('playlists: полный цикл — создать, добавить, переименовать, удалить трек', () => {
  const s = store.defaultState();
  const r = pl.createPlaylist(s, 'Вечер');
  assert(r.ok);
  s.tracks.tr1 = { id: 'tr1', artist: 'A', title: 'T1', url: 'u1', kind: 'full' };
  s.tracks.tr2 = { id: 'tr2', artist: 'A', title: 'T2', url: 'u2', kind: 'full' };
  pl.addTrackToPlaylist(s, r.id, 'tr1');
  pl.addTrackToPlaylist(s, r.id, 'tr2');
  const dup = pl.addTrackToPlaylist(s, r.id, 'tr1'); // повторное добавление не дублирует
  assert(dup.ok && dup.already === true);
  assert(pl.playlistTracks(s, r.id).length === 2);
  pl.renamePlaylist(s, r.id, 'Утро');
  assert(s.playlists[r.id].name === 'Утро');
  pl.removeTrackFromPlaylist(s, r.id, 'tr1');
  assert(pl.playlistTracks(s, r.id).length === 1);
  assert(s.playlists[r.id].trackIds.includes('tr2'));
  assert(!pl.createPlaylist(s, '   ').ok, 'пустое название отклоняется');
});

await test('playlists: списки плейлистов с треком и сортировка', () => {
  const s = store.defaultState();
  const r1 = pl.createPlaylist(s, 'A');
  const r2 = pl.createPlaylist(s, 'B');
  pl.addTrackToPlaylist(s, r1.id, 'q');
  assert.deepEqual(pl.playlistsContaining(s, 'q').map((x) => x.id), [r1.id]);
  assert(pl.playlistsContaining(s, 'zzz').length === 0);
  assert(pl.sortedPlaylists(s).length === 2);
});

await test('playlists: удаление плейлиста', () => {
  const s = store.defaultState();
  const r = pl.createPlaylist(s, 'X');
  assert(pl.deletePlaylist(s, r.id).ok);
  assert(!pl.deletePlaylist(s, r.id).ok);
});

await test('providers: дедупликация — полный трек важнее превью', () => {
  const full = { id: 'f', title: 'Song!', artist: 'Artist?', kind: 'full', url: 'u1' };
  const prev = { id: 'p', title: 'song', artist: 'artist', kind: 'preview', url: 'u2' };
  const merged = providers.mergeResults([[prev], [full]], 'song');
  assert(merged.length === 1);
  assert(merged[0].kind === 'full');
});

await test('providers: сортировка по релевантности — точное совпадение автора выше', () => {
  const a = { id: '1', title: 'Something', artist: 'Miyagi', kind: 'preview', url: 'u' };
  const b = { id: '2', title: 'Something', artist: 'Someone Else', kind: 'preview', url: 'u' };
  const merged = providers.mergeResults([[b, a]], 'miyagi');
  assert(merged[0].id === '1');
});

await test('providers: Openverse-фильтр отсекает freesound и короткие треки', () => {
  assert(!providers.isOpenverseResult({ provider: 'freesound', duration: 60000 }));
  assert(!providers.isOpenverseResult({ provider: 'jamendo', duration: 5000 }));
  assert(providers.isOpenverseResult({ provider: 'jamendo', duration: 31000 }));
  assert(providers.isOpenverseResult({ provider: 'jamendo', duration: null }));
});

await test('providers: iTunes-нормализация — только kind=song с previewUrl, обложка 600x600', () => {
  const n = providers.normalizeItunes({
    trackId: 5, trackName: 'N', artistName: 'A', collectionName: 'C',
    trackTimeMillis: 30000, previewUrl: 'http://x.m4a',
    artworkUrl100: 'https://is1-ssl.mzstatic.com/100x100bb.jpg',
    trackViewUrl: 'https://music.apple.com/t', artistId: 77, primaryGenreName: 'Pop', kind: 'song',
  });
  assert(n.kind === 'preview' && n.artwork.includes('600x600bb') && n.pageUrl.includes('music.apple.com'));
});

await test('player: новый трек останавливает предыдущий даже при кроссфейде 0', async () => {
  const p = createPlayer({ createAudio: fakeAudioFactory(), crossfade: 0, tickMs: 0 });
  await p.playTrack(T('a', 'X'));
  const first = p._activeEl;
  assert(!first.paused);
  await p.playTrack(T('b', 'X'));
  // При кроссфейде 0 используется тот же элемент (со сменой src) — звучит ровно один трек:
  assert(p.currentTrack().id === 'b');
  assert(p._b.paused === true, 'второй элемент не играет');
  if (first !== p._activeEl) assert(first.paused, 'предыдущий элемент обязан замолчать');
  await p.playTrack(T('c', 'X'));
  assert(p._b.paused === true && p._current.id === 'c');
  p.dispose();
});

await test('player: кроссфейд-таймер отменяется новым запуском и не гасит новый трек', async () => {
  const p = createPlayer({ createAudio: fakeAudioFactory(), crossfade: 0.25, tickMs: 0 });
  await p.playTrack(T('a', 'X'));
  const first = p._activeEl;
  await p.playTrack(T('b', 'X'));
  const second = p._activeEl;
  assert(second !== first, 'кроссфейд использует второй элемент');
  assert(!second.paused);
  await wait(450); // дольше кроссфейда: старый таймер должен был бы смолчаться
  assert(!second.paused || p.currentTrack().id !== 'b', 'новый трек не должен быть остановлен кроссфейдом');
  assert(first.paused, 'старый элемент затихает');
  p.dispose();
});

await test('player: перемотка не запускает кроссфейд', async () => {
  const p = createPlayer({ createAudio: fakeAudioFactory(), crossfade: 2, tickMs: 0 });
  await p.playTrack(T('a', 'X'));
  const el = p._activeEl;
  const tokenBefore = p._cfToken;
  p.seek(42);
  assert(p._cfToken === tokenBefore, 'кроссфейд не должен запускаться при перемотке');
  assert(p._activeEl === el);
  p.dispose();
});

await test('player: повтор одного трека перезапускает его', async () => {
  const started = [];
  const p = createPlayer({
    createAudio: fakeAudioFactory(), crossfade: 0, tickMs: 0, repeat: 'one',
    onTrackStart: (t) => started.push(t.id),
  });
  p.setQueue([T('a', 'X')], 0);
  await p.playQueueAt(0);
  started.length = 0;
  p._activeEl.fire('ended');
  await wait(20);
  assert(started[0] === 'a', 'трек должен перезапуститься');
  p.dispose();
});

await test('player: очередь с repeat all закольцовывается, без autoplay — стоп на конце', async () => {
  const p = createPlayer({ createAudio: fakeAudioFactory(), crossfade: 0, tickMs: 0, repeat: 'all', autoplay: false });
  p.setQueue([T('a', 'X'), T('b', 'X')], 0);
  await p.playQueueAt(1);
  p._activeEl.fire('ended');
  await wait(20);
  assert(p._current === null || p._activeEl.paused, 'без автоперехода очередь останавливается');
  p.dispose();
  const p2 = createPlayer({ createAudio: fakeAudioFactory(), crossfade: 0, tickMs: 0, repeat: 'all', autoplay: true });
  p2.setQueue([T('a', 'X'), T('b', 'X')], 1);
  await p2.playQueueAt(1);
  p2._activeEl.fire('ended');
  await wait(20);
  assert(p2.currentTrack().id === 'a', 'repeat all возвращает к началу очереди');
  p2.dispose();
});

await test('player: мёртвый источник не даёт бесконечного перебора — после двух ошибок стоп', async () => {
  const errors = [];
  const p = createPlayer({
    createAudio: fakeAudioFactory(), crossfade: 0, tickMs: 0,
    onError: (t, m, fatal) => errors.push({ t: t.id, fatal }),
  });
  p.setQueue([T('a', 'X'), T('b', 'X')], 0);
  await p.playQueueAt(0);
  p._activeEl.fire('error');
  await wait(20);
  assert(p.currentTrack().id === 'b', 'переключился на следующий');
  // Пользователь снова открывает «мёртвый» трек — вторая ошибка без прогресса останавливает
  await p.playQueueAt(0);
  p._activeEl.fire('error');
  await wait(20);
  assert(errors.some((e) => e.fatal), 'должен остановиться с фатальной ошибкой');
  assert(p._activeEl.paused, 'очередь не крутится дальше бесконечно');
  p.dispose();
});

await test('player: счётчик ошибок сбрасывается после реального прогресса', async () => {
  const p = createPlayer({ createAudio: fakeAudioFactory(), crossfade: 0, tickMs: 0 });
  await p.playTrack(T('a', 'X'));
  p._activeEl.fire('timeupdate', {}); // currentTime ещё 0 — сброса нет
  assert(p._errors.get('a') == null);
  p._activeEl.currentTime = 2;
  p._activeEl.fire('timeupdate', {});
  assert(p._errors.get('a') === 0, 'после currentTime > 1 счётчик сброшен');
  p.dispose();
});

await test('store: кэш ограничен 60 записями и живёт 6 часов', () => {
  let cache = {};
  for (let i = 0; i < 70; i++) cache = store.cachePut(cache, 'k' + i, { i });
  assert(Object.keys(cache).length <= 61, 'limit: ' + Object.keys(cache).length);
  cache['fresh'] = { ts: Date.now(), data: 1 };
  assert(store.cacheGet(cache, 'fresh') !== null);
  cache['stale'] = { ts: Date.now() - 7 * 3600 * 1000, data: 2 };
  assert(store.cacheGet(cache, 'stale') === null);
});

await test('store: экспорт → импорт сохраняет лайки и плейлисты', () => {
  const s = store.defaultState();
  s.tracks.t1 = T('t1', 'A');
  store.likeTrack(s, 't1');
  const r = pl.createPlaylist(s, 'Вечернее');
  pl.addTrackToPlaylist(s, r.id, 't1');
  const json = store.exportLibrary(s);
  const res = store.importLibrary(json);
  assert(res.ok);
  assert(res.state.likes.t1 != null);
  assert(res.state.playlists[r.id] && res.state.playlists[r.id].trackIds.includes('t1'));
  assert(store.importLibrary('not json').ok === false);
});

console.log('\nИтого: ' + passed + ' ok, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
