// player.js — очередь, кроссфейд, повтор, перемешивание, Media Session.
// Создаётся фабрикой: createPlayer({ createAudio }) — для тестов передаётся подставной Audio.

export function createPlayer({
  createAudio,
  crossfade = 0,        // секунды 0–12
  autoplay = true,
  repeat = 'off',       // 'off' | 'one' | 'all'
  shuffle = false,
  volume = 1,
  tickMs = 250,         // 0 — без внутреннего таймера (для тестов)
  onTrackStart = null,  // (track, el)
  onProgress = null,    // (track, posSec, durSec)
  onEnded = null,       // (track) — до авторешения очереди
  onError = null,       // (track, message, fatal)
  onStateChange = null, // () — изменились repeat/shuffle/playing
  mediaSession = (typeof navigator !== 'undefined' && navigator.mediaSession) || null,
} = {}) {
  const p = {
    crossfade, autoplay, repeat, shuffle, volume,
    onStateChange,
    _tracks: [],       // очередь — массив треков
    _index: -1,
    _current: null,    // текущий трек
    _a: null, _b: null,
    _activeEl: null,
    _cfToken: 0,
    _fadeTimers: new Set(),
    _errors: new Map(),      // id -> число ошибок
    _errorProgress: new Map(), // id -> было реального продвижения
    _endedFired: false,
  };

  function el(id) {
    if (!id) return null;
    const found = p._tracks.find((t) => t.id === id);
    return found || null;
  }

  function newAudio() {
    const a = createAudio();
    a.volume = p.volume;
    a.preload = 'auto';
    a.addEventListener('ended', () => handleEnded(a));
    a.addEventListener('error', () => handleError(a));
    a.addEventListener('timeupdate', () => {
      if (a.currentTime > 1) {
        // Реальный прогресс — сбрасываем счётчик ошибок трека на этом элементе
        const id = elSrcId(a);
        if (id) { p._errors.set(id, 0); p._errorProgress.set(id, true); }
      }
      if (a === p._activeEl && p._current && onProgress) {
        onProgress(p._current, a.currentTime, a.duration || 0);
      }
    });
    return a;
  }

  function elSrcId(a) {
    if (p._current && (a === p._a || a === p._b)) return p._current.id;
    return null;
  }

  p._a = newAudio();
  p._b = newAudio();
  p._activeEl = p._a;

  // ---- Публичное состояние ----
  p.currentTrack = () => p._current;
  p.isPlaying = () => !!(p._activeEl && !p._activeEl.paused);
  p.position = () => (p._activeEl ? p._activeEl.currentTime || 0 : 0);
  p.duration = () => (p._activeEl && p._activeEl.duration && isFinite(p._activeEl.duration) ? p._activeEl.duration : (p._current ? (p._current.durationMs || 0) / 1000 : 0));
  p.queueIds = () => p._tracks.map((t) => t.id);
  p.queueIndex = () => p._index;

  p.setCrossfade = (sec) => { p.crossfade = clamp01(sec, 0, 12); notify(); };
  p.setAutoplay = (v) => { p.autoplay = !!v; notify(); };
  p.setRepeat = (mode) => { p.repeat = ['off', 'one', 'all'].includes(mode) ? mode : 'off'; notify(); };
  p.setShuffle = (v) => { p.shuffle = !!v; notify(); };
  p.setVolume = (v) => {
    p.volume = clamp01(v, 0, 1);
    if (p._activeEl) p._activeEl.volume = p.volume;
    // Второй элемент в момент кроссфейда не трогаем — там своя огибающая
    notify();
  };
  p.toggleRepeat = () => {
    p.repeat = p.repeat === 'off' ? 'all' : p.repeat === 'all' ? 'one' : 'off';
    notify();
    return p.repeat;
  };

  function notify() { if (p.onStateChange) p.onStateChange(); }

  // ---- Очередь ----
  p.setQueue = (tracks, startIndex = 0) => {
    stopAll();
    p._tracks = (tracks || []).filter(Boolean);
    p._index = p._tracks.length ? Math.max(0, Math.min(p._tracks.length - 1, startIndex)) : -1;
  };

  // ---- Запуск трека ----
  // opts.stopPrevious: гарантированно остановить предыдущий, даже при кроссфейде 0.
  async function startTrack(track, { allowCrossfade = true } = {}) {
    if (!track || !track.url) return false;
    p._cfToken++;                       // токен: любой новый запуск отменяет незавершённые кроссфейды
    const token = p._cfToken;

    const oldEl = p._activeEl;
    const oldTrack = p._current;
    const doCrossfade = allowCrossfade && p.crossfade > 0 && oldEl && !oldEl.paused && oldEl.src;

    let newEl;
    if (doCrossfade) {
      newEl = oldEl === p._a ? p._b : p._a;
    } else {
      // Кроссфейд выключен или тишина: используем тот же элемент, но предыдущий обязан замолчать
      if (oldEl) {
        cancelFades(oldEl);
        oldEl.pause();
        try { oldEl.currentTime = 0; } catch (_) {}
      }
      newEl = p._a; // при отсутствии кроссфейда всегда один элемент — упрощает отладку
    }

    p._current = track;
    p._endedFired = false;
    newEl.src = track.url;
    newEl.volume = doCrossfade ? 0.0001 : p.volume;
    newEl.currentTime = 0;

    try {
      await newEl.play();
    } catch (e) {
      // Отменённый autoplay браузера или сетевая ошибка — сообщаем
      if (onError) onError(track, 'Не удалось начать воспроизведение: ' + (e && e.name === 'NotAllowedError' ? 'нажмите «Слушать», чтобы разрешить звук' : 'источник недоступен'), true);
      return false;
    }

    if (token !== p._cfToken) {
      // Пока ждали play(), начался другой трек — гасим этот
      newEl.pause();
      return false;
    }

    if (doCrossfade) {
      const T = p.crossfade * 1000;
      fade(oldEl, oldEl.volume, 0.0001, T, token);
      fade(newEl, 0.0001, p.volume, T, token);
      setTimeout(() => {
        if (token !== p._cfToken) return;
        cancelFades(oldEl);
        oldEl.pause();
        try { oldEl.currentTime = 0; } catch (_) {}
      }, T + 60);
    }

    p._activeEl = newEl;
    if (onTrackStart) onTrackStart(track, newEl);
    updateMediaSession(track);
    notify(); // иконка play/пауза и визуализатор реагируют и на автопереход
    return true;
  }

  function fade(elEl, from, to, ms, token) {
    cancelFades(elEl);
    if (ms <= 0) { elEl.volume = to; return; }
    const steps = Math.max(1, Math.ceil(ms / 50));
    let i = 0;
    const interval = setInterval(() => {
      if (token !== p._cfToken) { clearInterval(interval); p._fadeTimers.delete(interval); return; }
      i++;
      elEl.volume = clamp01(from + (to - from) * (i / steps), 0, 1);
      if (i >= steps) { clearInterval(interval); p._fadeTimers.delete(interval); elEl.volume = to; }
    }, 50);
    p._fadeTimers.add(interval);
  }

  function cancelFades(target) {
    for (const interval of p._fadeTimers) clearInterval(interval);
    p._fadeTimers.clear();
  }

  function stopAll() {
    p._cfToken++;
    for (const a of [p._a, p._b]) {
      if (!a) continue;
      a.pause();
      try { a.currentTime = 0; } catch (_) {}
    }
    p._current = null;
  }

  // ---- Управление ----
  p.playTrack = async (track) => {
    const idx = p._tracks.findIndex((t) => t.id === track.id);
    if (idx >= 0) p._index = idx;
    return startTrack(track);
  };

  p.playQueueAt = async (index) => {
    if (p._tracks.length === 0) return false;
    p._index = Math.max(0, Math.min(p._tracks.length - 1, index));
    return startTrack(p._tracks[p._index]);
  };

  p.resume = async () => {
    if (p._activeEl && p._activeEl.src) {
      try { await p._activeEl.play(); notify(); return true; } catch (_) { return false; }
    }
    if (p._current) return startTrack(p._current, { allowCrossfade: false });
    return false;
  };

  p.pause = () => {
    for (const a of [p._a, p._b]) if (a && !a.paused) a.pause();
    notify();
  };

  p.togglePause = () => (p.isPlaying() ? p.pause() : p.resume());

  p.seek = (sec) => {
    // Перемотка не запускает кроссфейд: пользователь сам выбрал место.
    if (!p._activeEl) return;
    try { p._activeEl.currentTime = Math.max(0, sec); } catch (_) {}
  };

  p.nextIndex = (manual) => {
    if (p._tracks.length === 0) return -1;
    if (p.shuffle && manual) {
      if (p._tracks.length === 1) return 0;
      let i = p._index;
      while (i === p._index) i = Math.floor(Math.random() * p._tracks.length);
      return i;
    }
    const nxt = p._index + 1;
    if (nxt >= p._tracks.length) {
      return p.repeat === 'all' ? 0 : -1;
    }
    return nxt;
  };

  p.next = async (manual = true) => {
    const idx = p.nextIndex(manual);
    if (idx === -1) { p.pause(); return false; }
    return p.playQueueAt(idx);
  };

  p.prev = async () => {
    if (p.position() > 3) { p.seek(0); return true; } // стандартное поведение: сначала перемотка в начало
    const idx = p._index - 1;
    if (idx < 0) {
      if (p.repeat === 'all' && p._tracks.length) return p.playQueueAt(p._tracks.length - 1);
      p.seek(0);
      return false;
    }
    return p.playQueueAt(idx);
  };

  // ---- Завершение трека ----
  function handleEnded(a) {
    if (a !== p._activeEl || !p._current || p._endedFired) return;
    p._endedFired = true;
    const track = p._current;
    if (onEnded) onEnded(track);
    if (p.repeat === 'one') {
      startTrack(track, { allowCrossfade: false });
      return;
    }
    if (!p.autoplay) {
      // Автопереход выключен — очередь останавливается (вручную next всё ещё работает)
      p.pause();
      return;
    }
    p.next(true);
  }

  // ---- Ошибки: счётчик сбрасывается только после реального прогресса ----
  function handleError(a) {
    if (!p._current) return;
    const track = p._current;
    const count = (p._errors.get(track.id) || 0) + 1;
    p._errors.set(track.id, count);
    if (count >= 2) {
      // Источник мёртв дважды — не перебираем очередь бесконечно, останавливаемся
      if (onError) onError(track, 'Источник не отвечает. Попробуйте другой трек или обновите поиск.', true);
      p.pause();
      return;
    }
    if (onError) onError(track, 'Трек не воспроизводится, переключаюсь…', false);
    p.next(true);
  }

  // ---- Media Session: метаданные и кнопки наушников / экрана блокировки ----
  function updateMediaSession(track) {
    if (!mediaSession || !track) return;
    try {
      mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || 'Сразу',
        artwork: track.artwork ? [{ src: track.artwork, sizes: '512x512', type: 'image/jpeg' }] : [],
      });
      const set = (action, fn) => {
        try { mediaSession.setActionHandler(action, fn); } catch (_) {}
      };
      set('play', () => p.resume());
      set('pause', () => p.pause());
      set('previoustrack', () => p.prev());
      set('nexttrack', () => p.next());
    } catch (_) { /* Media Session недоступен — не критично */ }
  }

  // ---- Тик прогресса (для UI и сохранения позиции) ----
  let ticker = null;
  if (tickMs > 0) {
    ticker = setInterval(() => {
      if (p._current && onProgress && p._activeEl && !p._activeEl.paused) {
        onProgress(p._current, p._activeEl.currentTime || 0, p._activeEl.duration || 0);
      }
    }, tickMs);
  }
  p.dispose = () => { if (ticker) clearInterval(ticker); stopAll(); };

  return p;
}

function clamp01(v, min, max) {
  return Math.max(min, Math.min(max, v));
}
