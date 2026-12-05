import { RhythmChart, DIFFICULTIES, HIT_WINDOWS } from './rhythm-chart.js';

const LANE_SETS = {
  4: { names: ['D', 'F', 'J', 'K'], codes: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'] },
  5: { names: ['D', 'F', 'J', 'K', 'L'], codes: ['KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'] },
};
const DIFFICULTY_ORDER = ['easy', 'normal', 'hard', 'expert'];
const COLORS = ['#70f28b', '#ff667d', '#ffe066', '#55b9ff', '#ff9f43'];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const $ = (root, key) => root.querySelector(`[data-pg="${key}"]`);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FRAME_MS = 1000 / 60;

function number(key, fallback, min, max) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null || raw === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) ? clamp(value, min, max) : fallback;
  } catch { return fallback; }
}

function loadProgress() {
  try {
    const value = JSON.parse(localStorage.getItem('zg.sync.progress.v1') || '{}');
    return {
      clears: [...new Set((value.clears || []).map(String))].slice(0, 500),
      eighty: [...new Set((value.eighty || []).map(String))].slice(0, 500),
      bestAccuracy: clamp(Number(value.bestAccuracy) || 0, 0, 100),
      bestScore: clamp(Number(value.bestScore) || 0, 0, 999999999),
      bestCombo: clamp(Number(value.bestCombo) || 0, 0, 999999),
      fullCombo: Boolean(value.fullCombo),
    };
  } catch { return { clears: [], eighty: [], bestAccuracy: 0, bestScore: 0, bestCombo: 0, fullCombo: false }; }
}

export function mountPulse(view) {
  let destroyed = false;
  let state = 'title';
  let session = 0;
  let raf = 0;
  let chart = null;
  let notes = [];
  let noteCursor = 0;
  let chartPromise = null;
  let countdownEnd = 0;
  let countdownValue = 0;
  let score = 0;
  let combo = 0;
  let maxCombo = 0;
  let energy = 0;
  let judged = 0;
  let quality = 0;
  let perfect = 0;
  let great = 0;
  let good = 0;
  let misses = 0;
  let hits = 0;
  let holds = 0;
  let holdTicks = 0;
  let lastJudge = null;
  let lastOffset = 0;
  let difficulty = 'normal';
  try { difficulty = localStorage.getItem('zg.pulse.difficulty') || 'normal'; } catch {}
  if (!DIFFICULTIES[difficulty]) difficulty = 'normal';
  let laneCount = 4;
  let laneNames = LANE_SETS[4].names;
  let laneCodes = LANE_SETS[4].codes;
  let noteSpeed = number('zg.pulse.speed', 1.1, .7, 1.8);
  let lookahead = 2.15 / noteSpeed;
  let overdriveUntil = 0;
  let overdriveCapacity = 0;
  let overdriveActivations = 0;
  let calibration = number('zg.pulse.offset', 0, -200, 200);
  let sfxEnabled = number('zg.pulse.sfx', 1, 0, 1) === 1;
  let progress = loadProgress();
  const pressed = new Set();
  const activeHolds = new Map();
  const pointerLanes = new Map();
  const effects = [];
  const voices = new Set();
  const analyzer = new RhythmChart();
  const reduced = () => document.body.classList.contains('reduce-motion') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const track = Player.current;

  function applyDifficulty(id) {
    const level = DIFFICULTIES[id] || DIFFICULTIES.normal;
    laneCount = level.lanes;
    laneNames = LANE_SETS[laneCount].names;
    laneCodes = LANE_SETS[laneCount].codes;
    overdriveUntil = 0;
    overdriveCapacity = 0;
  }
  applyDifficulty(difficulty);

  view.innerHTML = `<section class="pulse-shell sync-shell" data-state="title" style="--lane-count:${laneCount}">
    <header class="pulse-head"><div><span class="pulse-kicker">ГЛАВНАЯ СЦЕНА · SOLO</span><h1>Синхронизация</h1></div><div class="pulse-head-status"><i></i><span>Единый отклик · сложность меняет чарт</span></div></header>
    <div class="pulse-layout">
      <section class="pulse-stage sync-stage" aria-label="Сцена ритм-игры">
        <canvas class="pulse-canvas sync-canvas" tabindex="0" aria-label="Нажимайте ${laneNames.join(' ')} в момент пересечения нот с линией. Длинные ноты удерживайте. Пробел активирует Overdrive."></canvas>
        <div class="sync-now"><img data-pg="cover" alt=""><span><b data-pg="track">${track ? esc(track.title) : 'Трек не выбран'}</b><small data-pg="artist">${track ? esc(artistsText(track.artists)) : 'Выберите музыку'}</small></span></div>
        <div class="pulse-hud">
          <div class="sync-score-block"><div class="sync-stars" data-pg="stars" aria-label="0 из 5 звёзд"></div><small>СЧЁТ</small><b data-pg="score">0</b></div>
          <div class="pulse-energy"><small data-pg="multiplier" data-multiplier="1">×1</small><span role="progressbar" aria-label="Заряд Overdrive" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" data-pg="energyMeter"><i data-pg="energyBar"></i></span><output data-pg="overdrive">OVERDRIVE</output></div>
          <div class="sync-run-stats"><div><small>ТОЧНОСТЬ</small><b data-pg="accuracy">—</b></div><div><small>СЕРИЯ</small><b data-pg="combo">0</b></div></div>
        </div>
        <div class="sync-judgement" data-pg="judgement" aria-live="polite"></div>
        <div class="sync-chart-info" data-pg="chartInfo">Ноты строятся из атак музыкального потока</div>
        <div class="pulse-overlay" data-pg="overlay"></div>
      </section>
      <aside class="pulse-side">
        <section class="pulse-track"><span class="pulse-side-label">ВЫСТУПЛЕНИЕ</span><div><img data-pg="sideCover" alt=""><span><b data-pg="sideTrack">${track ? esc(track.title) : 'Трек не выбран'}</b><small data-pg="sideArtist">${track ? esc(artistsText(track.artists)) : 'Запустите музыку перед игрой'}</small></span></div></section>
        <section class="pulse-difficulty"><span class="pulse-side-label">СЛОЖНОСТЬ</span><div data-pg="difficulties">${DIFFICULTY_ORDER.map((id) => `<button data-difficulty="${id}" aria-pressed="${id === difficulty}"><span>${DIFFICULTIES[id].label}</span><small>${DIFFICULTIES[id].lanes === 5 ? '5 клавиш · максимум' : '4 клавиши'}</small></button>`).join('')}</div></section>
        <section class="pulse-stats"><div><small>РЕКОРД</small><b data-pg="bestScore">${progress.bestScore.toLocaleString('ru-RU')}</b></div><div><small>СЕРИЯ</small><b data-pg="bestCombo">${progress.bestCombo}</b></div><div><small>ПРОЙДЕНО</small><b data-pg="clears">${progress.clears.length}</b></div></section>
        <section class="pulse-settings">
          <label><span>Скорость нот <output data-pg="speed">${noteSpeed.toFixed(2)}×</output></span><input data-pg="noteSpeed" aria-label="Скорость движения нот" type="range" min="0.7" max="1.8" step="0.05" value="${noteSpeed}"></label>
          <label><span>Калибровка <output data-pg="offset">${calibration} мс</output></span><input data-pg="calibration" aria-label="Калибровка игрового тайминга" type="range" min="-200" max="200" step="5" value="${calibration}"></label>
          <button class="pulse-sfx" data-pg-action="sfx" aria-pressed="${sfxEnabled}"><span>Звук попаданий</span><i></i></button>
          <small>Скорость и сложность не меняют окна попадания. Звуковая задержка учитывается автоматически.</small>
        </section>
        <div class="pulse-diagnostics" data-pg="diagnostics">Аудиочасы · до 60 FPS</div>
      </aside>
    </div>
    <footer class="pulse-controls sync-controls"></footer>
  </section>`;

  const root = view.querySelector('.pulse-shell');
  const stage = root.querySelector('.pulse-stage');
  const canvas = root.querySelector('canvas');
  const context = canvas.getContext('2d', { alpha: false });
  const overlay = $(root, 'overlay');
  let width = 1;
  let height = 1;
  let dpr = 1;
  let lastFrame = performance.now();
  let nextFrameAt = 0;
  let fps = 60;
  let fpsFrames = 0;
  let fpsAt = performance.now();
  let drawTotal = 0;
  let drawCount = 0;
  let drawMax = 0;
  const judgementEl = $(root, 'judgement');
  const difficultyButtons = [...root.querySelectorAll('[data-difficulty]')];
  const elementCache = new Map();

  function element(key) {
    let el = elementCache.get(key);
    if (!el?.isConnected) {
      el = $(root, key);
      if (el) elementCache.set(key, el);
    }
    return el;
  }
  function text(key, value) {
    const el = element(key);
    if (el && el.textContent !== String(value)) el.textContent = value;
  }
  function accuracy() { return judged ? Math.round(quality / judged * 1000) / 10 : 0; }
  function starCount() {
    const target = chart?.targetScore || Math.max(1, notes.length * 3000);
    const ratio = score / target;
    const thresholds = [.08, .25, .45, .68, .88];
    return thresholds.filter((threshold) => ratio >= threshold).length;
  }
  function baseMultiplier() { return Math.min(4, 1 + Math.floor(combo / 10)); }
  function multiplier() { return baseMultiplier() * (overdriveUntil > rawTime() ? 2 : 1); }
  function outputLatency() {
    const value = Number(AudioFX.ctx?.outputLatency);
    return Number.isFinite(value) && value > 0 ? Math.min(.5, value) : 0;
  }
  function rawTime() { return Math.max(0, (Player.audio.currentTime || 0) - outputLatency()); }
  function clock() { return rawTime() + calibration / 1000; }

  function updateTrack() {
    const current = Player.current;
    const title = current?.title || 'Трек не выбран';
    const artist = current ? artistsText(current.artists) : 'Запустите музыку перед игрой';
    text('track', title); text('sideTrack', title);
    text('artist', artist); text('sideArtist', artist);
    const src = current && typeof cover === 'function' ? cover(current, 300) : '';
    for (const key of ['cover', 'sideCover']) {
      const image = element(key);
      if (image && image.getAttribute('src') !== src) src ? image.src = src : image.removeAttribute('src');
    }
  }

  function updateHud() {
    text('score', Math.round(score).toLocaleString('ru-RU'));
    text('combo', combo);
    text('accuracy', judged ? `${accuracy().toLocaleString('ru-RU')}%` : '—');
    text('bestCombo', Math.max(maxCombo, progress.bestCombo));
    text('bestScore', Math.max(progress.bestScore, Math.round(score)).toLocaleString('ru-RU'));
    text('clears', progress.clears.length);
    const stars = starCount();
    const starEl = element('stars');
    if (starEl && starEl.dataset.value !== String(stars)) {
      starEl.dataset.value = String(stars);
      starEl.setAttribute('aria-label', `${stars} из 5 звёзд`);
      starEl.innerHTML = Array.from({ length: 5 }, (_, index) => `<span class="${index < stars ? 'earned' : ''}">★</span>`).join('');
    }
    const meter = element('energyMeter');
    if (meter) {
      meter.setAttribute('aria-valuenow', String(Math.round(energy)));
      meter.setAttribute('aria-label', overdriveUntil > rawTime() ? 'Overdrive активен' : 'Заряд Overdrive');
    }
    const bar = element('energyBar');
    if (bar) bar.style.width = `${clamp(energy, 0, 100)}%`;
    const overdriving = overdriveUntil > rawTime();
    const mult = multiplier();
    const multEl = element('multiplier');
    if (multEl) {
      multEl.textContent = `×${mult}`;
      multEl.style.setProperty('--streak', String(baseMultiplier() >= 4 ? 100 : Math.round((combo % 10) * 10)));
    }
    root.classList.toggle('is-overdrive', overdriving);
    root.classList.toggle('overdrive-ready', !overdriving && energy >= 50);
    text('overdrive', overdriving ? `OVERDRIVE · ${Math.max(1, Math.ceil(overdriveUntil - rawTime()))} с` : energy >= 50 ? 'ПРОБЕЛ · OVERDRIVE' : 'ЗАРЯД OVERDRIVE');
    const odButton = root.querySelector('[data-pg-action="overdrive"]');
    if (odButton) {
      odButton.disabled = state !== 'play' || overdriving || energy < 50;
      odButton.classList.toggle('ready', state === 'play' && !overdriving && energy >= 50);
    }
    root.dataset.difficulty = difficulty;
    difficultyButtons.forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.difficulty === difficulty));
      button.disabled = !['title', 'result'].includes(state);
    });
    if (chart) text('chartInfo', `${DIFFICULTIES[difficulty].label} · ${chart.notes.length} нот · ${chart.bpm} BPM · ${noteSpeed.toFixed(2)}×`);
    if (state === 'play') {
      const next = nextNote();
      text('diagnostics', `${fps} FPS · ${next ? `следующая ${laneNames[next.lane]} · ${Math.max(0, next.time - rawTime()).toFixed(2)} с` : 'финиш'} · аудиочасы`);
    }
  }

  function resetStats() {
    noteCursor = 0;
    score = combo = maxCombo = judged = quality = perfect = great = good = misses = hits = holds = holdTicks = 0;
    energy = 0;
    lastJudge = null;
    lastOffset = 0;
    overdriveUntil = 0;
    overdriveCapacity = 0;
    overdriveActivations = 0;
    pressed.clear();
    activeHolds.clear();
    effects.length = 0;
    notes = chart ? chart.notes.map((note) => ({ ...note, state: 'pending', judgement: null, ticks: 0 })) : [];
    delete root.dataset.result;
    updateHud();
  }

  function setState(next) {
    state = next;
    root.dataset.state = next;
    for (const button of root.querySelectorAll('[data-lane]')) button.disabled = next !== 'play';
    const pause = root.querySelector('[data-pg-action="pause"]');
    if (pause) {
      pause.disabled = !['play', 'countdown', 'pause'].includes(next);
      const paused = next === 'pause';
      const label = pause.querySelector('.pulse-pause-label');
      if (label) label.textContent = paused ? 'Далее' : 'Пауза';
      const glyph = pause.querySelector('.i');
      if (glyph) glyph.innerHTML = (window.ICONS || {})[paused ? 'play' : 'pause'] || '';
      pause.title = paused ? 'Далее (P)' : 'Пауза (P)';
    }
    if (next === 'title') {
      overlay.innerHTML = `<div class="pulse-dialog"><span class="pulse-kicker">ВАШ ВЫХОД НА СЦЕНУ</span><h2>Поймайте ритм.<br>Зажгите зал.</h2><p>Нажимайте <b>${laneNames.join(' ')}</b>, когда нота коснётся круглого рецептора. Длинные ноты удерживайте. Светлые фразы заряжают Overdrive.</p>${Player.current ? '<button class="pulse-primary" data-pg-action="start">Начать выступление</button>' : '<button class="pulse-primary" data-pg-action="music">Сначала выбрать музыку</button>'}<small>Сложность выбирается справа · Enter — старт · P — пауза</small></div>`;
    } else if (next === 'prepare') {
      overlay.innerHTML = '<div class="pulse-dialog compact"><span class="pulse-kicker">ГОТОВИМ ВАШ ЧАРТ</span><h2>Слушаем трек</h2><p data-pg="prepareText">Читаем аудиопоток</p><div class="sync-prepare-meter"><i data-pg="prepareBar"></i></div><small>Атаки и ритм превращаются в ноты до начала выступления.</small></div>';
    } else if (next === 'countdown') {
      countdownValue = 0;
      overlay.innerHTML = `<div class="pulse-countdown"><small>ПРИГОТОВЬТЕСЬ</small><b data-pg="count">3</b><span>${laneNames.join(' ')} · длинную ноту удерживайте · Space — Overdrive</span></div>`;
    } else if (next === 'play') overlay.innerHTML = '';
    else if (next === 'pause') {
      overlay.innerHTML = '<div class="pulse-dialog compact"><span class="pulse-kicker">ВЫСТУПЛЕНИЕ ПРИОСТАНОВЛЕНО</span><h2>Пауза</h2><p>Музыка и ноты остановлены в одной точке.</p><button class="pulse-primary" data-pg-action="resume">Продолжить</button><button class="pulse-secondary" data-pg-action="restart">Начать заново</button><button class="pulse-secondary" data-pg-action="title">Сменить сложность</button></div>';
    } else if (next === 'result') {
      const stars = starCount();
      overlay.innerHTML = `<div class="pulse-dialog result"><span class="pulse-kicker">ВЫСТУПЛЕНИЕ ЗАВЕРШЕНО</span><div class="sync-result-stars">${Array.from({ length: 5 }, (_, index) => `<span class="${index < stars ? 'earned' : ''}">★</span>`).join('')}</div><h2>${stars === 5 ? 'Блестяще!' : stars >= 3 ? 'Отличное шоу' : 'Ещё один дубль'}</h2><div class="pulse-result-score">${Math.round(score).toLocaleString('ru-RU')}<small>ОЧКОВ</small></div><p>Точность ${accuracy().toLocaleString('ru-RU')}% · лучшая серия ${maxCombo}<br>Perfect ${perfect} · Great ${great} · Good ${good} · Miss ${misses}</p><button class="pulse-primary" data-pg-action="restart">Сыграть ещё раз</button><button class="pulse-secondary" data-pg-action="title">Сменить сложность</button></div>`;
    }
    for (const button of overlay.querySelectorAll('[data-pg-action]')) {
      button.addEventListener('click', (event) => { event.stopPropagation(); onClick(event); });
    }
    updateHud();
    if (next === 'pause') {
      pauseDrawTime = clock();
      draw(performance.now());
    } else startLoop();
  }

  async function prepare() {
    if (!Player.current) throw new Error('Сначала выберите трек');
    const key = `${Player.current.id}:${Player.audio.src}:${difficulty}`;
    if (chart && chart.key === key) return chart;
    if (chartPromise?.key === key) return chartPromise.promise;
    const sourceTrack = Player.current;
    const promise = analyzer.load(sourceTrack, Player.audio, (value, label) => {
      if (destroyed) return;
      text('prepareText', label);
      const bar = $(root, 'prepareBar');
      if (bar) bar.style.width = `${Math.round(value * 100)}%`;
    }, difficulty).then((value) => {
      if (!destroyed && Player.current === sourceTrack && `${Player.current?.id}:${Player.audio.src}:${difficulty}` === key) {
        value.key = key;
        chart = value;
        notes = chart.notes.map((note) => ({ ...note, state: 'pending' }));
      }
      return value;
    }).finally(() => { if (chartPromise?.key === key) chartPromise = null; });
    chartPromise = { key, promise };
    return promise;
  }

  let activeTrackId = String(track?.id || '');
  async function begin() {
    if (destroyed || ['prepare', 'countdown'].includes(state)) return false;
    if (!Player.current) { toast('Сначала включите трек', { iconName: 'note' }); return false; }
    activeTrackId = String(Player.current.id);
    const token = ++session;
    resetStats();
    setState('prepare');
    try {
      if (!Player.audio.src) {
        Player.playAt(Player.index);
        for (let i = 0; i < 100 && !Player.audio.src; i++) await wait(100);
      }
      await prepare();
      if (destroyed || token !== session) return false;
      if (!notes.length) throw new Error('В этом фрагменте не найдено подходящих атак. Попробуйте другой трек.');
      resetStats();
      Player.seek(0);
      Player.pause();
      countdownEnd = performance.now() + 3000;
      setState('countdown');
      AudioFX.ctx?.resume().catch(() => {});
      return true;
    } catch (error) {
      if (destroyed || token !== session) return false;
      setState('title');
      toast(error.message || 'Не удалось построить чарт', { error: true });
      return false;
    }
  }

  let pausedFrom = 'play';
  let countdownRemaining = 0;
  function pause(pauseAudio = true) {
    if (!['play', 'countdown'].includes(state)) return false;
    pausedFrom = state;
    countdownRemaining = state === 'countdown' ? Math.max(0, countdownEnd - performance.now()) : 0;
    clearInput();
    setState('pause');
    if (pauseAudio) Player.pause();
    return true;
  }
  function resume() {
    if (state !== 'pause' || destroyed) return false;
    if (pausedFrom === 'countdown') {
      countdownEnd = performance.now() + countdownRemaining;
      setState('countdown');
      Player.pause();
    } else {
      setState('play');
      Player.play();
    }
    lastFrame = performance.now();
    nextFrameAt = 0;
    AudioFX.ctx?.resume().catch(() => {});
    startLoop();
    return true;
  }
  function finish(completed = true) {
    if (destroyed || state === 'result') return false;
    clearInput();
    root.dataset.result = completed ? 'complete' : 'interrupted';
    if (completed) {
      const id = String(Player.current?.id || 'unknown');
      if (!progress.clears.includes(id)) progress.clears.push(id);
      if (accuracy() >= 80 && !progress.eighty.includes(id)) progress.eighty.push(id);
      progress.bestAccuracy = Math.max(progress.bestAccuracy, accuracy());
      progress.fullCombo ||= judged > 0 && misses === 0 && notes.every((note) => ['hit', 'skipped'].includes(note.state));
    }
    progress.bestScore = Math.max(progress.bestScore, Math.round(score));
    progress.bestCombo = Math.max(progress.bestCombo, maxCombo);
    try { localStorage.setItem('zg.sync.progress.v1', JSON.stringify(progress)); } catch {}
    setState('result');
    Player.pause();
    tone(completed ? 'complete' : 'miss');
    return true;
  }

  function advanceNoteCursor() {
    while (noteCursor < notes.length && ['hit', 'miss', 'skipped'].includes(notes[noteCursor].state)) noteCursor++;
  }
  function nextNote(lane = null) {
    for (let i = noteCursor; i < notes.length; i++) {
      const note = notes[i];
      if (note.state === 'pending' && (lane == null || note.lane === lane)) return note;
    }
    return null;
  }

  function activateOverdrive(forcedTime = null) {
    const time = forcedTime == null ? rawTime() : forcedTime;
    if (state !== 'play' || energy < 50 || overdriveUntil > time) return false;
    overdriveCapacity = energy;
    overdriveUntil = time + 10;
    overdriveActivations++;
    lastJudge = 'overdrive';
    effects.push({ lane: -1, at: performance.now(), kind: 'overdrive', life: 280 });
    tone('overdrive');
    updateHud();
    return true;
  }

  function judge(note, kind, offset) {
    const weight = kind === 'perfect' ? 1 : kind === 'great' ? .85 : .6;
    judged++;
    quality += weight;
    hits++;
    if (kind === 'perfect') perfect++;
    else if (kind === 'great') great++;
    else good++;
    combo++;
    maxCombo = Math.max(maxCombo, combo);
    if (note.overdrive && overdriveUntil <= rawTime()) energy = clamp(energy + 20, 0, 100);
    const base = kind === 'perfect' ? 1000 : kind === 'great' ? 700 : 400;
    score += Math.round(base * baseMultiplier() * (overdriveUntil > rawTime() ? 2 : 1));
    note.judgement = kind;
    lastJudge = kind;
    lastOffset = offset;
    note.state = note.duration ? 'holding' : 'hit';
    if (note.duration) { activeHolds.set(note.lane, note); holds++; }
    effects.push({ lane: note.lane, at: performance.now(), kind, life: kind === 'perfect' ? 460 : 380 });
    tone(kind);
  }

  function miss(note, broken = false) {
    if (!note || ['hit', 'miss'].includes(note.state)) return;
    note.state = 'miss';
    note.judgement = broken ? 'broken' : 'miss';
    activeHolds.delete(note.lane);
    if (!broken) judged++;
    else quality = Math.max(0, quality - .4);
    misses++;
    combo = 0;
    lastJudge = broken ? 'broken' : 'miss';
    lastOffset = 0;
    effects.push({ lane: note.lane, at: performance.now(), kind: 'miss', life: 300 });
    tone('miss');
  }

  function press(lane, forcedTime = null) {
    if (state !== 'play' || destroyed || pressed.has(lane)) return false;
    pressed.add(lane);
    const time = forcedTime == null ? clock() : forcedTime;
    const suspended = notes.find((note) => note.lane === lane && note.state === 'holding');
    if (suspended) {
      if (time <= suspended.time + suspended.duration + HIT_WINDOWS.good) {
        activeHolds.set(lane, suspended);
        lastJudge = 'hold';
        return true;
      }
      miss(suspended, true);
      return false;
    }
    let target = null;
    let distance = Infinity;
    for (let i = noteCursor; i < notes.length; i++) {
      const note = notes[i];
      if (note.lane !== lane || note.state !== 'pending') continue;
      const delta = time - note.time;
      if (Math.abs(delta) <= HIT_WINDOWS.good && Math.abs(delta) < distance) { target = note; distance = Math.abs(delta); }
      if (note.time > time + HIT_WINDOWS.good) break;
    }
    if (!target) { judgeEmpty(lane); return false; }
    const offset = time - target.time;
    const kind = distance <= HIT_WINDOWS.perfect ? 'perfect' : distance <= HIT_WINDOWS.great ? 'great' : 'good';
    judge(target, kind, offset);
    return true;
  }

  function judgeEmpty(lane) {
    combo = 0;
    lastJudge = 'empty';
    effects.push({ lane, at: performance.now(), kind: 'empty', life: 300 });
  }
  function release(lane) {
    pressed.delete(lane);
    const note = activeHolds.get(lane);
    if (!note) return;
    const offset = clock() - (note.time + note.duration);
    if (offset < -HIT_WINDOWS.good) { miss(note, true); return; }
    // Точное отпускание в конце удержания приносит бонус: отсечку видно на полосе.
    if (Math.abs(offset) <= HIT_WINDOWS.perfect) {
      score += Math.round(250 * multiplier());
      lastJudge = 'hold';
      lastOffset = offset;
    }
  }
  function clearInput() {
    pressed.clear();
    activeHolds.clear();
    pointerLanes.clear();
    for (const button of root.querySelectorAll('[data-lane].pressed')) button.classList.remove('pressed');
  }

  function update(time) {
    if (state !== 'play') return;
    if (overdriveUntil) {
      if (time >= overdriveUntil) { overdriveUntil = 0; overdriveCapacity = 0; energy = 0; }
      else energy = overdriveCapacity * clamp((overdriveUntil - time) / 10, 0, 1);
    }
    advanceNoteCursor();
    for (let i = noteCursor; i < notes.length; i++) {
      const note = notes[i];
      if (note.state === 'pending' && note.time > time + HIT_WINDOWS.good) break;
      if (note.state === 'pending' && time > note.time + HIT_WINDOWS.good) miss(note);
      if (note.state === 'holding') {
        const end = note.time + note.duration;
        if (!activeHolds.has(note.lane)) {
          if (time > end + HIT_WINDOWS.good) miss(note, true);
          continue;
        }
        if (time >= end) {
          note.state = 'hit';
          activeHolds.delete(note.lane);
          score += Math.round((350 + note.duration * 300) * multiplier());
          lastJudge = 'hold';
        } else {
          const tick = Math.floor(clamp((time - note.time) / note.duration, 0, 1) * 10);
          if (tick > (note.ticks || 0)) {
            score += (tick - (note.ticks || 0)) * 30 * multiplier();
            holdTicks += tick - (note.ticks || 0);
            note.ticks = tick;
          }
        }
      }
    }
    const last = notes[notes.length - 1];
    const duration = Number(Player.audio.duration) || chart?.duration || 0;
    const audioTime = Number(Player.audio.currentTime) || 0;
    if (duration > 0) {
      if (Player.audio.ended || audioTime >= duration - .03) finish(true);
    } else if (last && rawTime() > last.time + last.duration + 1.25) finish(true);
  }

  function tone(kind) {
    if (!sfxEnabled || !AudioFX.ctx || AudioFX.ctx.state !== 'running') return;
    const ctx = AudioFX.ctx;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    const at = ctx.currentTime;
    const frequency = { perfect: 880, great: 660, good: 520, miss: 120, complete: 740, overdrive: 440 }[kind] || 420;
    oscillator.type = kind === 'miss' ? 'triangle' : 'sine';
    oscillator.frequency.setValueAtTime(frequency, at);
    if (kind === 'complete' || kind === 'overdrive') oscillator.frequency.exponentialRampToValueAtTime(kind === 'overdrive' ? 880 : 1100, at + .25);
    gain.gain.setValueAtTime(.0001, at);
    gain.gain.exponentialRampToValueAtTime(kind === 'miss' ? .009 : .014, at + .008);
    gain.gain.exponentialRampToValueAtTime(.0001, at + (kind === 'complete' || kind === 'overdrive' ? .32 : .07));
    oscillator.connect(gain).connect(ctx.destination);
    voices.add(oscillator);
    oscillator.onended = () => { voices.delete(oscillator); oscillator.disconnect(); gain.disconnect(); };
    oscillator.start(at);
    oscillator.stop(at + .35);
  }

  const staticLayer = document.createElement('canvas');
  const staticContext = staticLayer.getContext('2d', { alpha: false });
  let staticBuilds = 0;
  function geometry() {
    const laneWidth = Math.min(width * .68, 820);
    const left = (width - laneWidth) / 2;
    const horizon = Math.max(100, height * .19);
    const hitY = height - Math.max(138, height * .23);
    const topWidth = laneWidth * .36;
    return { laneWidth, left, horizon, hitY, topWidth };
  }

  function renderStatic() {
    staticLayer.width = canvas.width;
    staticLayer.height = canvas.height;
    const target = staticContext;
    target.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bg = target.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, '#07112d'); bg.addColorStop(.42, '#25104c'); bg.addColorStop(.72, '#5a135e'); bg.addColorStop(1, '#0b1634');
    target.fillStyle = bg; target.fillRect(0, 0, width, height);
    const light = target.createRadialGradient(width * .5, height * .15, 0, width * .5, height * .15, width * .65);
    light.addColorStop(0, 'rgba(61,235,255,.54)'); light.addColorStop(.25, 'rgba(151,61,255,.24)'); light.addColorStop(.7, 'rgba(255,43,158,.08)'); light.addColorStop(1, 'rgba(0,0,0,0)');
    target.fillStyle = light; target.fillRect(0, 0, width, height);
    // Арка, лучи и зал рисуются в draw(): они живут в такт музыке, а не висят картинкой.
    const { laneWidth, left, horizon, hitY, topWidth } = geometry();
    const trackGradient = target.createLinearGradient(0, horizon, 0, height);
    trackGradient.addColorStop(0, 'rgba(6,7,24,.88)'); trackGradient.addColorStop(.62, 'rgba(12,10,34,.94)'); trackGradient.addColorStop(1, '#17123a');
    target.fillStyle = trackGradient; target.beginPath();
    target.moveTo(left + (laneWidth - topWidth) / 2, horizon); target.lineTo(left + (laneWidth + topWidth) / 2, horizon);
    target.lineTo(left + laneWidth, height); target.lineTo(left, height); target.closePath(); target.fill();
    for (let lane = 0; lane <= laneCount; lane++) {
      const bottom = left + laneWidth * lane / laneCount;
      const top = left + (laneWidth - topWidth) / 2 + topWidth * lane / laneCount;
      target.strokeStyle = lane === 0 || lane === laneCount ? 'rgba(172,147,255,.45)' : 'rgba(181,164,255,.17)';
      target.lineWidth = lane === 0 || lane === laneCount ? 2 : 1;
      target.beginPath(); target.moveTo(top, horizon); target.lineTo(bottom, height); target.stroke();
    }
    staticBuilds++;
  }

  // ---------- Живая сцена: лучи, арка и зал откликаются на музыку ----------
  const freq = new Uint8Array(1024);
  const scene = { bass: 0, mid: 0, high: 0, energy: 0 };
  function readSpectrum() {
    const analyser = AudioFX.analyser;
    if (!AudioFX.ready || !analyser || state !== 'play') {
      scene.bass *= .9; scene.mid *= .9; scene.high *= .9; scene.energy *= .9;
      return scene;
    }
    analyser.getByteFrequencyData(freq);
    const bins = analyser.frequencyBinCount;
    const hz = (analyser.context?.sampleRate || 48000) / analyser.fftSize;
    const bassEnd = Math.max(2, Math.round(160 / hz));
    const midEnd = Math.max(bassEnd + 1, Math.round(2000 / hz));
    const highEnd = Math.min(bins, Math.round(6000 / hz));
    let bass = 0;
    let mid = 0;
    let high = 0;
    for (let i = 1; i < highEnd; i++) {
      const value = freq[i] / 255;
      if (i < bassEnd) bass += value;
      else if (i < midEnd) mid += value;
      else high += value;
    }
    scene.bass = bass / Math.max(1, bassEnd - 1);
    scene.mid = mid / Math.max(1, midEnd - bassEnd);
    scene.high = high / Math.max(1, highEnd - midEnd);
    scene.energy = (scene.bass + scene.mid + scene.high) / 3;
    return scene;
  }

  function drawScene(now, overdriving) {
    const live = reduced() ? { bass: 0, mid: 0, high: 0, energy: 0 } : readSpectrum();
    const pulse = 1 + live.energy * .05;
    context.save();
    context.lineWidth = Math.max(12, width * .014) * (1 + live.bass * .25);
    for (let ring = 0; ring < 3; ring++) {
      context.strokeStyle = ['rgba(41,230,255,.18)', 'rgba(255,58,190,.18)', 'rgba(255,214,69,.12)'][ring];
      context.globalAlpha = Math.min(1, .7 + live.bass * .9);
      context.beginPath();
      context.ellipse(width / 2, height * .18, width * (.32 + ring * .12) * pulse, height * (.22 + ring * .08) * pulse, 0, Math.PI, Math.PI * 2);
      context.stroke();
    }
    const beams = [[.12, '#44e9ff'], [.29, '#ff4bb6'], [.71, '#ffd44d'], [.88, '#6e78ff']];
    for (const [position, color] of beams) {
      const sway = Math.sin(now * .0011 + position * 9) * .03 + (position - .5) * live.mid * .12;
      const gradient = context.createLinearGradient(position * width, 0, width / 2, height * .62);
      gradient.addColorStop(0, color);
      gradient.addColorStop(1, 'rgba(20,10,60,0)');
      context.globalAlpha = Math.min(.4, .07 + live.bass * .2 + (overdriving ? .08 : 0));
      context.fillStyle = gradient;
      context.beginPath();
      context.moveTo(position * width - 8, 0); context.lineTo(position * width + 8, 0);
      context.lineTo(width * .5 + (position + sway - .5) * width * .6, height * .68);
      context.lineTo(width * .5 + (position + sway - .5) * width * .25, height * .68);
      context.closePath();
      context.fill();
    }
    if (overdriving) {
      // Overdrive: зал загорается над горизонтом.
      const flash = .5 + .5 * Math.sin(now * .012);
      const glow = context.createRadialGradient(width * .5, height * .18, 0, width * .5, height * .18, width * .45);
      glow.addColorStop(0, `rgba(255,214,90,${(.16 + flash * .16).toFixed(3)})`);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      context.globalAlpha = 1;
      context.fillStyle = glow;
      context.fillRect(0, 0, width, height * .5);
    }
    context.restore();
    // Зал подпрыгивает в такт: у каждого зрителя своя фаза, чтобы толпа не дышала строем.
    context.fillStyle = 'rgba(3,5,18,.62)';
    for (let index = 0; index < Math.ceil(width / 26); index++) {
      const x = index * 26 + (index % 3) * 4;
      const hop = live.bass * (7 + (index % 4) * 3) * (.6 + .4 * Math.sin(now * .004 + index));
      const y = height * .18 + (index % 5) * 3 - hop;
      context.beginPath(); context.arc(x, y - 12, 4 + index % 2, 0, Math.PI * 2); context.fill();
      context.fillRect(x - 5, y - 7, 10, 18);
    }
  }

  function draw(now) {
    context.drawImage(staticLayer, 0, 0, width, height);
    const overdrivingNow = overdriveUntil > rawTime();
    drawScene(now, overdrivingNow);
    const { laneWidth, left, horizon, hitY, topWidth } = geometry();
    const time = state === 'pause' ? pauseDrawTime : clock();
    const overdriving = overdriveUntil > rawTime();
    for (let lane = 0; lane < laneCount; lane++) {
      const bottomL = left + laneWidth * lane / laneCount;
      const bottomR = left + laneWidth * (lane + 1) / laneCount;
      const topL = left + (laneWidth - topWidth) / 2 + topWidth * lane / laneCount;
      const topR = left + (laneWidth - topWidth) / 2 + topWidth * (lane + 1) / laneCount;
      context.fillStyle = pressed.has(lane) ? `${COLORS[lane]}30` : lane % 2 ? 'rgba(0,0,0,.10)' : 'rgba(255,255,255,.018)';
      context.beginPath(); context.moveTo(topL, horizon); context.lineTo(topR, horizon); context.lineTo(bottomR, hitY + 40); context.lineTo(bottomL, hitY + 40); context.closePath(); context.fill();
    }
    // Тактовые линии едут вместе с нотами: каждая четвёртая — граница такта.
    // Если оценка попала в полудоли, тактовую сетку рисуем по удвоенному периоду.
    const rawPeriod = chart?.period || 0;
    const period = rawPeriod > .15 && rawPeriod < .42 ? rawPeriod * 2 : rawPeriod;
    if (period > .15) {
      const phase = chart?.beatPhase || 0;
      const first = Math.ceil((time - .12 - phase) / period);
      const last = Math.floor((time + lookahead - phase) / period);
      for (let beat = first; beat <= last; beat++) {
        const until = phase + beat * period - time;
        const eased = Math.pow(clamp(1 - until / lookahead, 0, 1), 1.62);
        const y = horizon + eased * (hitY - horizon);
        const currentWidth = topWidth + (laneWidth - topWidth) * eased;
        const bar = ((beat % 4) + 4) % 4 === 0;
        context.strokeStyle = bar ? 'rgba(189,169,255,.36)' : 'rgba(189,169,255,.13)';
        context.lineWidth = bar ? 2 : 1;
        context.beginPath(); context.moveTo((width - currentWidth) / 2, y); context.lineTo((width + currentWidth) / 2, y); context.stroke();
      }
    }
    if (overdriving) {
      // Овердрайв: полотно светится, по краям бегут молнии.
      const glow = context.createLinearGradient(0, horizon, 0, hitY + 40);
      glow.addColorStop(0, 'rgba(255,214,90,.06)');
      glow.addColorStop(.55, 'rgba(140,200,255,.10)');
      glow.addColorStop(1, 'rgba(255,214,90,.20)');
      context.fillStyle = glow;
      context.beginPath();
      context.moveTo(left + (laneWidth - topWidth) / 2, horizon); context.lineTo(left + (laneWidth + topWidth) / 2, horizon);
      context.lineTo(left + laneWidth, hitY + 40); context.lineTo(left, hitY + 40); context.closePath(); context.fill();
      const boltSeed = Math.floor(now / 70);
      for (let side = 0; side < 2; side++) {
        const edge = side ? left + laneWidth + 5 : left - 5;
        context.strokeStyle = side ? 'rgba(150,215,255,.9)' : 'rgba(255,214,90,.9)';
        context.lineWidth = 2.5;
        context.beginPath(); context.moveTo(edge, horizon);
        const segments = 9;
        for (let i = 1; i <= segments; i++) {
          const y = horizon + (hitY + 25 - horizon) * (i / segments);
          const noise = Math.sin((boltSeed + i * 7 + side * 13) * 12.9898) * 43758.5453;
          context.lineTo(edge + (noise - Math.floor(noise) - .5) * 26, y);
        }
        context.stroke();
      }
    }
    context.strokeStyle = overdriving ? '#ffd65a' : '#d7c8ff'; context.lineWidth = 3;
    context.beginPath(); context.moveTo(left - 3, hitY); context.lineTo(left + laneWidth + 3, hitY); context.stroke();
    const keyRadiusX = laneWidth / laneCount * .34;
    for (let lane = 0; lane < laneCount; lane++) {
      const keyX = left + laneWidth * (lane + .5) / laneCount;
      context.fillStyle = pressed.has(lane) ? COLORS[lane] : '#17122f';
      context.strokeStyle = COLORS[lane]; context.lineWidth = pressed.has(lane) ? 4 : 2.5;
      context.beginPath(); context.ellipse(keyX, hitY, keyRadiusX, 11, 0, 0, Math.PI * 2); context.fill(); context.stroke();
      context.strokeStyle = 'rgba(255,255,255,.65)'; context.lineWidth = 1;
      context.beginPath(); context.ellipse(keyX, hitY - 1, keyRadiusX * .78, 6, 0, Math.PI, Math.PI * 2); context.stroke();
      context.fillStyle = pressed.has(lane) ? '#101124' : '#f5f2ff'; context.font = '800 13px Inter, sans-serif'; context.textAlign = 'center'; context.textBaseline = 'middle';
      context.fillText(laneNames[lane], keyX, hitY + 28);
    }
    if (state === 'play' || state === 'pause') {
      for (let i = noteCursor; i < notes.length; i++) {
        const note = notes[i];
        if (['hit', 'miss', 'skipped'].includes(note.state)) continue;
        const until = note.time - time;
        if (until > lookahead) break;
        const holding = note.state === 'holding';
        if (holding ? time > note.time + note.duration + .2 : until < -.2) continue;
        const p = holding ? 1 : clamp(1 - until / lookahead, 0, 1);
        const eased = Math.pow(p, 1.62);
        const y = horizon + eased * (hitY - horizon);
        const currentWidth = topWidth + (laneWidth - topWidth) * eased;
        const currentLeft = left + (laneWidth - currentWidth) / 2;
        const x = currentLeft + currentWidth * (note.lane + .5) / laneCount;
        const noteWidth = currentWidth / laneCount * .70;
        const noteHeight = 10 + eased * 15;
        const laneColor = note.overdrive ? '#e9fbff' : COLORS[note.lane];
        // Светящиеся ноты: фразы Overdrive и все ноты, пока Overdrive активен.
        const glowing = !reduced() && (note.overdrive || overdriving);
        if (glowing) { context.shadowColor = note.overdrive ? 'rgba(190,240,255,.95)' : laneColor; context.shadowBlur = 10 + eased * 8; }
        if (note.duration) {
          const endP = clamp(1 - (note.time + note.duration - time) / lookahead, 0, 1);
          const endY = horizon + Math.pow(endP, 1.62) * (hitY - horizon);
          context.fillStyle = note.overdrive ? 'rgba(169,238,255,.65)' : `${laneColor}8c`;
          context.beginPath(); context.roundRect(x - noteWidth * .17, Math.min(y, endY), noteWidth * .34, Math.max(4, Math.abs(y - endY)), 4); context.fill();
          // Отсечка: в этот момент клавишу нужно отпустить.
          context.fillStyle = note.overdrive ? '#ffffff' : laneColor;
          context.beginPath(); context.roundRect(x - noteWidth * .5, endY - 3, noteWidth, 6, 3); context.fill();
        }
        context.fillStyle = 'rgba(2,3,15,.72)';
        context.beginPath(); context.roundRect(x - noteWidth / 2 - 2, y - noteHeight / 2 + 3, noteWidth + 4, noteHeight, 6); context.fill();
        context.fillStyle = '#15142b'; context.strokeStyle = laneColor; context.lineWidth = 2 + eased;
        context.beginPath(); context.roundRect(x - noteWidth / 2, y - noteHeight / 2, noteWidth, noteHeight, 6); context.fill(); context.stroke();
        context.strokeStyle = note.overdrive ? '#ffffff' : 'rgba(255,255,255,.75)'; context.lineWidth = 1.3;
        context.beginPath(); context.moveTo(x - noteWidth * .34, y - noteHeight * .23); context.lineTo(x + noteWidth * .34, y - noteHeight * .23); context.stroke();
        if (glowing) context.shadowBlur = 0;
      }
    }
    // Передышка: до следующей ноты далеко — подсказываем, что это пауза в музыке, а не сбой.
    if (state === 'play') {
      const upcoming = nextNote();
      const wait = upcoming ? upcoming.time - time : 0;
      if (wait > 2.2) {
        context.globalAlpha = clamp((wait - 2.2) / .5, 0, 1) * .85;
        context.fillStyle = '#e9fdff';
        context.font = '600 18px Inter, sans-serif';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(`ПЕРЕДЫШКА · ${Math.max(1, Math.ceil(wait - 1.2))} с`, width / 2, horizon + (hitY - horizon) * .42);
        context.globalAlpha = 1;
      }
    }
    // Эффекты: вспышка на рецепторе, расходящееся кольцо и искры. Массив чистится всегда —
    // иначе при «уменьшении движения» он рос бы без конца.
    for (let index = effects.length - 1; index >= 0; index--) {
      const effect = effects[index];
      const age = now - effect.at;
      const life = effect.life || 380;
      if (age > life) { effects.splice(index, 1); continue; }
      if (reduced()) continue;
      const fade = 1 - age / life;
      if (effect.lane < 0) {
        // Активация Overdrive: короткая вспышка всего зала.
        context.globalAlpha = fade * .34;
        context.fillStyle = '#fff3cf';
        context.fillRect(0, 0, width, height);
        context.globalAlpha = 1;
        continue;
      }
      const x = left + laneWidth * (effect.lane + .5) / laneCount;
      if (effect.kind === 'miss' || effect.kind === 'empty') {
        // Промах: дорожка гаснет, ноты не взрываются.
        const dim = context.createLinearGradient(0, hitY - 70, 0, hitY + 24);
        dim.addColorStop(0, 'rgba(5,6,15,0)');
        dim.addColorStop(1, 'rgba(5,6,15,.42)');
        context.globalAlpha = fade;
        context.fillStyle = dim;
        context.fillRect(left + laneWidth * effect.lane / laneCount, hitY - 70, laneWidth / laneCount, 94);
        context.globalAlpha = fade * .7;
        context.fillStyle = '#9b96af';
        for (let spark = 0; spark < 5; spark++) {
          const angle = spark * Math.PI * .4 + effect.lane;
          const distance = keyRadiusX * .5 + age * .05 + spark * 2;
          context.fillRect(x + Math.cos(angle) * distance, hitY - Math.sin(angle) * distance, 3, 3);
        }
        context.globalAlpha = 1;
        continue;
      }
      const color = COLORS[effect.lane];
      const flash = clamp(1 - age / 170, 0, 1);
      if (flash > 0) {
        const gradient = context.createRadialGradient(x, hitY, 0, x, hitY, keyRadiusX * 2.2);
        gradient.addColorStop(0, color);
        gradient.addColorStop(1, 'rgba(0,0,0,0)');
        context.globalAlpha = flash * .62;
        context.fillStyle = gradient;
        context.beginPath(); context.ellipse(x, hitY, keyRadiusX * 2.2, keyRadiusX, 0, 0, Math.PI * 2); context.fill();
      }
      const ring = clamp(age / 330, 0, 1);
      if (ring < 1) {
        context.globalAlpha = (1 - ring) * .85;
        context.strokeStyle = color; context.lineWidth = 2;
        context.beginPath(); context.ellipse(x, hitY, keyRadiusX * (1 + ring * 1.7), keyRadiusX * (1 + ring * 1.7) * .44, 0, 0, Math.PI * 2); context.stroke();
      }
      const sparks = effect.kind === 'perfect' ? 14 : 9;
      context.globalAlpha = fade;
      context.fillStyle = color;
      for (let spark = 0; spark < sparks; spark++) {
        const angle = spark * (Math.PI * 2 / sparks) + effect.lane;
        const distance = keyRadiusX * .6 + age * .1 + (spark % 3) * 3;
        const size = 2 + (spark % 3);
        context.fillRect(x + Math.cos(angle) * distance, hitY - Math.abs(Math.sin(angle)) * distance * .85, size, size);
      }
      context.globalAlpha = 1;
    }
    // Удерживаемая нота: непрерывный поток искр и пульсирующее кольцо.
    if (state === 'play' && !reduced() && activeHolds.size) {
      for (const lane of activeHolds.keys()) {
        const x = left + laneWidth * (lane + .5) / laneCount;
        const pulse = (now % 240) / 240;
        context.globalAlpha = .6 * (1 - pulse);
        context.strokeStyle = COLORS[lane]; context.lineWidth = 2;
        context.beginPath(); context.ellipse(x, hitY, keyRadiusX * (1 + pulse * .9), keyRadiusX * (1 + pulse * .9) * .44, 0, 0, Math.PI * 2); context.stroke();
        context.globalAlpha = .85;
        context.fillStyle = COLORS[lane];
        for (let spark = 0; spark < 6; spark++) {
          const angle = now * .004 + spark * 1.05;
          const distance = keyRadiusX * .5 + ((now * .12 + spark * 9) % 28);
          context.fillRect(x + Math.cos(angle) * distance, hitY - Math.abs(Math.sin(angle)) * distance * .9, 2.5, 2.5);
        }
      }
      context.globalAlpha = 1;
    }
    if (lastJudge && state === 'play') {
      const labels = { perfect: 'PERFECT', great: 'GREAT', good: 'GOOD', miss: 'MISS', broken: 'HOLD BREAK', empty: 'MISS', hold: 'HOLD COMPLETE', overdrive: 'OVERDRIVE!' };
      const colors = { perfect: '#ffffff', great: '#8feaff', good: '#ffe18a', miss: '#ff7e91', broken: '#ff7e91', empty: '#aaa5b7', hold: '#8fffb1', overdrive: '#ffd65a' };
      const value = `${labels[lastJudge] || ''}${lastOffset && ['perfect', 'great', 'good'].includes(lastJudge) ? ` ${lastOffset > 0 ? '+' : ''}${Math.round(lastOffset * 1000)} мс` : ''}`;
      if (judgementEl.textContent !== value) judgementEl.textContent = value;
      if (judgementEl.dataset.kind !== lastJudge) { judgementEl.style.color = colors[lastJudge] || '#fff'; judgementEl.dataset.kind = lastJudge; }
    } else if (judgementEl.textContent) judgementEl.textContent = '';
  }

  let resizeRaf = 0;
  let lastResize = 0;
  function resize(force = false) {
    if (destroyed) return;
    const now = performance.now();
    if (window.ZgResize?.active && !force && now - lastResize < 50) {
      if (!resizeRaf) resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; resize(); });
      return;
    }
    lastResize = now;
    width = Math.max(1, stage.clientWidth); height = Math.max(1, stage.clientHeight);
    const fullDpr = Math.min(devicePixelRatio || 1, 1.25);
    dpr = window.ZgResize?.active ? Math.min(fullDpr, .65) : fullDpr;
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderStatic();
  }
  const resizeObserver = new ResizeObserver(() => resize());
  resizeObserver.observe(stage);
  const onWindowResizing = (event) => { if (!event.detail?.active) resize(true); };
  window.addEventListener('zg:window-resizing', onWindowResizing);

  let pauseDrawTime = 0;
  function frame(now) {
    raf = 0;
    if (destroyed || document.hidden || state === 'pause') return;
    const idleView = ['title', 'prepare', 'result'].includes(state);
    const interval = idleView ? 100 : FRAME_MS;
    if (nextFrameAt && now + .35 < nextFrameAt) { raf = requestAnimationFrame(frame); return; }
    if (!nextFrameAt || now - nextFrameAt > 250) nextFrameAt = now;
    do { nextFrameAt += interval; } while (nextFrameAt <= now);
    const dt = Math.min(.05, (now - lastFrame) / 1000);
    lastFrame = now;
    fpsFrames++;
    if (now - fpsAt > 900) { fps = Math.round(fpsFrames * 1000 / (now - fpsAt)); fpsFrames = 0; fpsAt = now; }
    if (state === 'countdown') {
      const left = countdownEnd - now;
      const count = Math.max(1, Math.ceil(left / 1000));
      if (count !== countdownValue) { countdownValue = count; text('count', count); tone('good'); }
      if (left <= 0) { setState('play'); Player.play(); }
    }
    if (state === 'play') update(clock());
    const drawStarted = performance.now();
    draw(now);
    const drawElapsed = performance.now() - drawStarted;
    drawTotal += drawElapsed; drawCount++; drawMax = Math.max(drawMax, drawElapsed);
    if (now - (frame.lastHud || 0) > 100) { updateHud(); frame.lastHud = now; }
    if (state !== 'pause') raf = requestAnimationFrame(frame);
  }
  function startLoop() {
    if (!raf && !destroyed && !document.hidden && state !== 'pause') {
      lastFrame = performance.now();
      raf = requestAnimationFrame(frame);
    }
  }

  function restart() { session++; return begin(); }
  function showTitle() { session++; clearInput(); setState('title'); Player.pause(); }
  function toggleSfx(button) {
    sfxEnabled = !sfxEnabled;
    button.setAttribute('aria-pressed', String(sfxEnabled));
    try { localStorage.setItem('zg.pulse.sfx', sfxEnabled ? '1' : '0'); } catch {}
    if (!sfxEnabled) for (const voice of voices) { try { voice.stop(); } catch {} }
    else tone('good');
  }

  function onClick(event) {
    const difficultyButton = event.target.closest('button[data-difficulty]');
    if (difficultyButton && root.contains(difficultyButton)) { chooseDifficulty(difficultyButton.dataset.difficulty); return; }
    const button = event.target.closest('[data-pg-action]');
    if (!button || !root.contains(button)) return;
    const action = button.dataset.pgAction;
    if (action === 'start') begin();
    else if (action === 'restart') restart();
    else if (action === 'resume') resume();
    else if (action === 'pause') state === 'pause' ? resume() : pause();
    else if (action === 'overdrive') activateOverdrive();
    else if (action === 'title') showTitle();
    else if (action === 'music') App.navigate('wave');
    else if (action === 'sfx') toggleSfx(button);
  }

  function onKeyDown(event) {
    if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]')) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const lane = laneCodes.indexOf(event.code);
    if (lane < 0 && !['KeyP', 'Escape', 'Enter', 'Space'].includes(event.code)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.repeat) return;
    if (event.code === 'KeyP' || event.code === 'Escape') { state === 'pause' ? resume() : pause(); return; }
    if (event.code === 'Enter') {
      if (state === 'title') begin(); else if (state === 'pause') resume(); else if (state === 'result') restart();
      return;
    }
    if (event.code === 'Space') {
      if (state === 'play') activateOverdrive();
      else if (state === 'title') begin(); else if (state === 'pause') resume(); else if (state === 'result') restart();
      return;
    }
    if (lane >= 0) { root.querySelector(`[data-lane="${lane}"]`)?.classList.add('pressed'); press(lane); }
  }
  function onKeyUp(event) {
    const lane = laneCodes.indexOf(event.code);
    if (lane < 0) return;
    event.preventDefault(); event.stopImmediatePropagation();
    root.querySelector(`[data-lane="${lane}"]`)?.classList.remove('pressed'); release(lane);
  }

  let laneCleanups = [];
  function bindLaneButtons() {
    laneCleanups.forEach((cleanup) => cleanup());
    laneCleanups = [];
    root.style.setProperty('--lane-count', laneCount);
    root.querySelector('.sync-controls').innerHTML = `${laneNames.map((key, i) => `<button data-lane="${i}" style="--lane-color:${COLORS[i]}" aria-label="Дорожка ${key}"><kbd>${key}</kbd><span>ДОРОЖКА ${i + 1}</span></button>`).join('')}<button class="pulse-overdrive" data-pg-action="overdrive" title="Активировать Overdrive (Пробел)"><kbd>SPACE</kbd><span>OVERDRIVE</span></button><button class="pulse-pause" data-pg-action="pause" title="Пауза (P)">${icon('pause')}<span class="pulse-pause-label">Пауза</span></button>`;
    for (const button of root.querySelectorAll('[data-lane]')) {
      const lane = Number(button.dataset.lane);
      const down = (event) => { if (state !== 'play') return; event.preventDefault(); button.setPointerCapture(event.pointerId); pointerLanes.set(event.pointerId, lane); button.classList.add('pressed'); press(lane); };
      const up = (event) => { if (pointerLanes.get(event.pointerId) !== lane) return; pointerLanes.delete(event.pointerId); button.classList.remove('pressed'); release(lane); };
      button.addEventListener('pointerdown', down); button.addEventListener('pointerup', up); button.addEventListener('pointercancel', up);
      laneCleanups.push(() => { button.removeEventListener('pointerdown', down); button.removeEventListener('pointerup', up); button.removeEventListener('pointercancel', up); });
    }
    renderStatic();
  }
  function chooseDifficulty(id) {
    if (!DIFFICULTIES[id] || id === difficulty) return;
    // Кнопки доступны только между выступлениями; программная смена в тестах
    // корректно останавливает текущий отсчёт и не оставляет старый анализ в фоне.
    if (!['title', 'result'].includes(state)) Player.pause();
    difficulty = id;
    try { localStorage.setItem('zg.pulse.difficulty', id); } catch {}
    session++;
    chart = null; notes = []; chartPromise = null;
    applyDifficulty(id);
    bindLaneButtons(); clearInput(); resetStats(); updateTrack(); resize(true); setState('title');
  }

  function onTrackEvent() {
    const id = String(Player.current?.id || '');
    if (id === activeTrackId && ['prepare', 'countdown'].includes(state)) { updateTrack(); return; }
    activeTrackId = id;
    session++;
    chart = null; notes = []; chartPromise = null;
    resetStats(); updateTrack(); setState('title');
  }
  function onStateEvent() {
    if (Player.audio.ended && state === 'play') { finish(true); return; }
    if (!Player.playing && state === 'play') pause(false);
  }
  function onSeekEvent() {
    if (!['play', 'pause'].includes(state)) return;
    clearInput();
    score = combo = maxCombo = judged = quality = perfect = great = good = misses = hits = holds = holdTicks = 0;
    energy = 0; overdriveUntil = 0; overdriveCapacity = 0;
    for (const note of notes) { note.state = note.time < rawTime() - .12 ? 'skipped' : 'pending'; note.judgement = null; note.ticks = 0; }
    noteCursor = 0;
    updateHud();
  }
  function onVisibility() {
    if (document.hidden) {
      if (['play', 'countdown'].includes(state)) pause(true);
      cancelAnimationFrame(raf); raf = 0;
    } else { nextFrameAt = 0; startLoop(); }
  }
  function onCalibrationInput(event) { calibration = clamp(Number(event.target.value) || 0, -200, 200); text('offset', `${calibration} мс`); }
  function onCalibrationChange() { try { localStorage.setItem('zg.pulse.offset', String(calibration)); } catch {} }
  function onSpeedInput(event) {
    noteSpeed = clamp(Number(event.target.value) || 1.1, .7, 1.8);
    lookahead = 2.15 / noteSpeed;
    text('speed', `${noteSpeed.toFixed(2)}×`);
  }
  function onSpeedChange() { try { localStorage.setItem('zg.pulse.speed', String(noteSpeed)); } catch {} }

  root.addEventListener('click', onClick);
  window.addEventListener('keydown', onKeyDown, true); window.addEventListener('keyup', onKeyUp, true);
  document.addEventListener('visibilitychange', onVisibility);
  Player.events.addEventListener('track', onTrackEvent); Player.events.addEventListener('state', onStateEvent); Player.events.addEventListener('seek', onSeekEvent);
  $(root, 'calibration').addEventListener('input', onCalibrationInput); $(root, 'calibration').addEventListener('change', onCalibrationChange);
  $(root, 'noteSpeed').addEventListener('input', onSpeedInput); $(root, 'noteSpeed').addEventListener('change', onSpeedChange);
  bindLaneButtons(); updateTrack(); resize(true); setState('title');
  if (Player.current && Player.audio.src) prepare().catch(() => {});

  const api = {
    get state() { return state; },
    setDifficulty: chooseDifficulty,
    start: begin, restart, pause, resume, finish,
    resetFixture() { resetStats(); Player.seek(0); },
    hit: (lane, time) => press(Number(lane), time),
    release,
    activateOverdrive,
    async perfectNext() {
      const note = nextNote();
      if (!note) return false;
      Player.seek(Math.max(0, note.time - .06));
      await wait(75);
      const hit = press(note.lane);
      if (note.duration) { await wait((note.duration + .18) * 1000); release(note.lane); }
      return hit;
    },
    inject(lane = 0, time = rawTime(), duration = 0, overdrive = false) {
      const note = { id: Math.max(0, ...notes.map((n) => n.id)) + 1, lane: clamp(Number(lane) || 0, 0, laneCount - 1), time: Number(time), duration: Number(duration) || 0, overdrive: Boolean(overdrive), state: 'pending', judgement: null };
      notes.push(note); notes.sort((a, b) => a.time - b.time); noteCursor = 0; return note.id;
    },
    chargeOverdrive(value = 100) { energy = clamp(Number(value) || 0, 0, 100); updateHud(); },
    progress: () => ({ ...progress, clears: [...progress.clears], eighty: [...progress.eighty] }),
    metrics: () => ({
      state, result: root.dataset.result || null, fps, score: Math.round(score), combo, maxCombo, energy, accuracy: accuracy(), judged, perfect, great, good, hits, misses, holds, holdTicks,
      pending: notes.filter((n) => n.state === 'pending').length, holding: notes.filter((n) => n.state === 'holding').length, skipped: notes.filter((n) => n.state === 'skipped').length,
      activeHolds: activeHolds.size, chartNotes: notes.length, onsets: chart?.onsets || 0,
      method: chart?.method || null, bpm: chart?.bpm || null, inferred: chart?.inferred || 0,
      period: chart?.period || null, beatPhase: chart?.beatPhase || 0, holds: chart?.holds || 0, overdriveNotes: chart?.overdrive || 0,
      laneSpread: chart?.laneSpread || [], sections: chart?.sections || 0, calibration, noteSpeed, sfxEnabled, trackTime: rawTime(), judgedTime: clock(), lastJudge, lastOffset,
      difficulty, laneCount, outputLatency: outputLatency(), overdriveUntil, overdriveActivations, stars: starCount(), multiplier: multiplier(), baseMultiplier: baseMultiplier(), scoreScale: 1,
      hitWindows: { ...HIT_WINDOWS }, lookahead, drawAvg: drawCount ? drawTotal / drawCount : 0, drawMax, drawCount, staticBuilds, noteCursor,
      nextNote: nextNote() ? { ...nextNote() } : null, playing: Player.playing,
    }),
  };
  window.__pulseTest = api;
  return {
    ...api,
    destroy() {
      if (destroyed) return;
      destroyed = true; session++;
      cancelAnimationFrame(raf); cancelAnimationFrame(resizeRaf); resizeObserver.disconnect(); analyzer.destroy(); clearInput();
      window.removeEventListener('zg:window-resizing', onWindowResizing);
      root.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKeyDown, true); window.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('visibilitychange', onVisibility);
      Player.events.removeEventListener('track', onTrackEvent); Player.events.removeEventListener('state', onStateEvent); Player.events.removeEventListener('seek', onSeekEvent);
      $(root, 'calibration').removeEventListener('input', onCalibrationInput); $(root, 'calibration').removeEventListener('change', onCalibrationChange);
      $(root, 'noteSpeed').removeEventListener('input', onSpeedInput); $(root, 'noteSpeed').removeEventListener('change', onSpeedChange);
      laneCleanups.forEach((cleanup) => cleanup());
      for (const voice of voices) { voice.onended = null; try { voice.stop(); } catch {} try { voice.disconnect(); } catch {} }
      voices.clear();
      if (window.__pulseTest === api) delete window.__pulseTest;
    },
  };
}
