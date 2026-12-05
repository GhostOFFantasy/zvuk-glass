const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const DIFFICULTIES = {
  easy: { label: 'Лёгкий', lanes: 4, density: .45, score: 1 },
  normal: { label: 'Средний', lanes: 4, density: .72, score: 1 },
  hard: { label: 'Сложный', lanes: 4, density: 1.35, score: 1 },
  expert: { label: 'Эксперт', lanes: 5, density: 1.75, score: 1 },
};
// Сложность меняет чарт и пятую дорожку, но не делает управление менее отзывчивым.
export const HIT_WINDOWS = Object.freeze({ perfect: .05, great: .09, good: .15 });

/* Готовые чарты хранятся между запусками: анализ скачивает и декодирует весь поток, а повторная
   игра того же трека должна стартовать сразу. Версия сбрасывает кэш при смене алгоритма. */
const STORE_PREFIX = 'zg.pulse.chart.v4.';
const STORE_LIMIT = 12;

function packChart(chart) {
  return {
    at: Date.now(),
    notes: chart.notes.map((n) => [n.lane, +n.time.toFixed(4), +n.duration.toFixed(3), +n.strength.toFixed(4), n.overdrive ? 1 : 0, n.chord ? 1 : 0]),
    bpm: chart.bpm, period: chart.period, beatPhase: chart.beatPhase, onsets: chart.onsets, inferred: chart.inferred,
    holds: chart.holds, overdrive: chart.overdrive, laneSpread: chart.laneSpread, sections: chart.sections,
    lanes: chart.lanes, lookahead: chart.lookahead, difficulty: chart.difficulty, scoreScale: chart.scoreScale,
    targetScore: chart.targetScore, duration: chart.duration, method: chart.method,
  };
}

function unpackChart(packed) {
  if (!packed || !Array.isArray(packed.notes) || !packed.notes.length) return null;
  const notes = packed.notes.map((row, index) => ({
    id: index + 1, lane: row[0], time: row[1], duration: row[2], strength: row[3],
    overdrive: Boolean(row[4]), chord: Boolean(row[5]), state: 'pending', judgement: null, ticks: 0,
  }));
  return {
    notes, bpm: packed.bpm, period: packed.period, beatPhase: packed.beatPhase, onsets: packed.onsets, inferred: packed.inferred || 0,
    holds: packed.holds || 0, overdrive: packed.overdrive || 0, laneSpread: packed.laneSpread || [], sections: packed.sections || 0,
    windows: { ...HIT_WINDOWS }, lanes: packed.lanes, lookahead: packed.lookahead, difficulty: packed.difficulty,
    scoreScale: packed.scoreScale || 1, targetScore: packed.targetScore, duration: packed.duration, method: packed.method || 'spectral-flux',
  };
}

function readStored(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? unpackChart(JSON.parse(raw)) : null;
  } catch { return null; }
}

function writeStored(key, chart) {
  try {
    localStorage.setItem(key, JSON.stringify(packChart(chart)));
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (!name || !name.startsWith(STORE_PREFIX)) continue;
      let at = 0;
      try { at = JSON.parse(localStorage.getItem(name))?.at || 0; } catch { at = 0; }
      keys.push([name, at]);
    }
    keys.sort((a, b) => a[1] - b[1]);
    for (const [name] of keys.slice(0, Math.max(0, keys.length - STORE_LIMIT))) localStorage.removeItem(name);
  } catch { /* кэш не обязателен: без него чарт просто пересчитается */ }
}

/* Чарт строится до старта. Спектральный поток отмечает атаки звука, а не громкость кадра. */
export class RhythmChart {
  constructor() {
    this.cache = new Map();
    this.pending = null;
  }

  async load(track, audio, progress = () => {}, difficulty = 'normal') {
    if (!track || !audio?.src) throw new Error('Сначала запустите музыкальный поток');
    const level = DIFFICULTIES[difficulty] ? difficulty : 'normal';
    const key = `${track.id}:${audio.src}:${level}`;
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.pending?.key === key) return this.pending.promise;
    const storeKey = `${STORE_PREFIX}${track.id}.${level}`;
    const stored = readStored(storeKey);
    if (stored) {
      this.cache.set(key, stored);
      if (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value);
      progress(1, `${stored.notes.length} нот · ритм из кэша`);
      return stored;
    }
    const promise = this.analyze(track, audio.src, progress, level)
      .then((chart) => {
        this.cache.set(key, chart);
        if (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value);
        writeStored(storeKey, chart);
        return chart;
      })
      .finally(() => { if (this.pending?.key === key) this.pending = null; });
    this.pending = { key, promise };
    return promise;
  }

  async analyze(track, src, progress, difficulty) {
    progress(.04, 'Читаю аудиопоток');
    const bytes = await fetchAll(src);
    progress(.22, 'Определяю атаки и частоты');
    const context = AudioFX.ctx || new AudioContext();
    const decoded = await context.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const sampleRate = 11025;
    progress(.36, 'Микширую и уменьшаю сигнал');
    const signal = mixDown(decoded, sampleRate);
    progress(.48, 'Строю спектральную карту');
    const features = spectralFlux(signal, sampleRate);
    progress(.72, 'Размечаю ноты и удержания');
    const chart = makeChart(features, track, decoded.duration, difficulty);
    chart.method = 'spectral-flux';
    chart.duration = decoded.duration;
    progress(1, `${chart.notes.length} нот · ритм готов`);
    return chart;
  }

  destroy() { this.cache.clear(); this.pending = null; }
}

async function fetchAll(src) {
  const chunks = [];
  let start = 0;
  let total = 0;
  for (let part = 0; part < 128; part++) {
    const response = await fetch(src, { headers: { Range: `bytes=${start}-${start + 2097151}` } });
    if (!response.ok) throw new Error(`Аудиопоток недоступен (${response.status})`);
    const range = response.headers.get('Content-Range');
    const match = range?.match(/bytes\s+(\d+)-(\d+)\/(\d+)/i);
    const data = new Uint8Array(await response.arrayBuffer());
    if (!data.length) break;
    chunks.push(data);
    start += data.length;
    if (match) total = Number(match[3]);
    if ((total && start >= total) || response.status === 200 || data.length < 2097152) break;
  }
  const bytes = new Uint8Array(start);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  if (bytes.length < 1024) throw new Error('Пустой аудиопоток');
  return bytes;
}

function mixDown(decoded, targetRate) {
  const channels = [];
  for (let index = 0; index < decoded.numberOfChannels; index++) channels.push(decoded.getChannelData(index));
  const ratio = decoded.sampleRate / targetRate;
  const output = new Float32Array(Math.max(1, Math.ceil(decoded.duration * targetRate)));
  for (let index = 0; index < output.length; index++) {
    const position = index * ratio;
    const left = Math.floor(position);
    const right = Math.min(decoded.length - 1, left + 1);
    const fraction = position - left;
    let value = 0;
    for (const channel of channels) value += channel[left] + (channel[right] - channel[left]) * fraction;
    output[index] = value / channels.length;
  }
  return output;
}

function spectralFlux(signal, rate) {
  const size = 512;
  const hop = 128;
  const bins = size / 2;
  const rev = new Uint16Array(size);
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    rev[i] = j;
  }
  const cos = new Float32Array(bins);
  const sin = new Float32Array(bins);
  const window = new Float32Array(size);
  for (let i = 0; i < bins; i++) { cos[i] = Math.cos(-2 * Math.PI * i / size); sin[i] = Math.sin(-2 * Math.PI * i / size); }
  for (let i = 0; i < size; i++) window[i] = .5 - .5 * Math.cos(2 * Math.PI * i / (size - 1));
  const count = Math.max(1, Math.floor((signal.length - size) / hop));
  const flux = new Float32Array(count);
  const bass = new Float32Array(count);
  const treble = new Float32Array(count);
  const centroid = new Float32Array(count);
  const level = new Float32Array(count);
  const bandLow = new Float32Array(count);
  const bandMid = new Float32Array(count);
  const bandHigh = new Float32Array(count);
  const real = new Float32Array(size);
  const imag = new Float32Array(size);
  const previous = new Float32Array(bins);
  const current = new Float32Array(bins);
  for (let frame = 0; frame < count; frame++) {
    const at = frame * hop;
    for (let i = 0; i < size; i++) { real[i] = signal[at + i] * window[i]; imag[i] = 0; }
    for (let i = 0; i < size; i++) {
      const j = rev[i];
      if (j <= i) continue;
      let t = real[i]; real[i] = real[j]; real[j] = t;
      t = imag[i]; imag[i] = imag[j]; imag[j] = t;
    }
    for (let length = 2; length <= size; length <<= 1) {
      const half = length >> 1;
      const step = size / length;
      for (let i = 0; i < size; i += length) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const a = i + j;
          const b = a + half;
          const tr = real[b] * cos[k] - imag[b] * sin[k];
          const ti = real[b] * sin[k] + imag[b] * cos[k];
          real[b] = real[a] - tr; imag[b] = imag[a] - ti;
          real[a] += tr; imag[a] += ti;
        }
      }
    }
    let positive = 0;
    let low = 0;
    let high = 0;
    let weighted = 0;
    let energy = 0;
    let kick = 0;
    let body = 0;
    let air = 0;
    for (let k = 2; k < bins; k++) {
      const hz = k * rate / size;
      if (hz > 5000) break;
      const magnitude = Math.hypot(real[k], imag[k]) / size;
      current[k] = magnitude;
      const difference = Math.max(0, magnitude - previous[k]);
      positive += difference * (hz < 190 ? 1.35 : hz > 1800 ? .78 : 1);
      if (hz < 190) low += difference;
      if (hz > 1800) high += magnitude;
      // Полосы для дорожек: бочка и бас, середина (вокал, гитара), верх (хэты, тарелки).
      if (hz < 150) kick += difference;
      else if (hz < 2000) body += difference;
      else air += difference;
      weighted += hz * magnitude;
      energy += magnitude;
    }
    flux[frame] = positive;
    bass[frame] = low;
    treble[frame] = high;
    centroid[frame] = energy ? weighted / energy : 0;
    level[frame] = energy;
    bandLow[frame] = kick;
    bandMid[frame] = body;
    bandHigh[frame] = air;
    previous.set(current);
  }
  return { flux, bass, treble, centroid, level, bandLow, bandMid, bandHigh, hop, size, rate };
}

function median(values, fallback = .5) {
  if (!values.length) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/* Фаза сетки долей: сдвиг, при котором сильные атаки ближе всего к долям. */
function gridPhase(onsets, period, averageStrength) {
  if (!(period > 0) || !onsets.length) return 0;
  const strong = onsets.filter((onset) => onset.strength >= averageStrength);
  if (!strong.length) return 0;
  const steps = 48;
  let best = 0;
  let bestCost = Infinity;
  for (let i = 0; i < steps; i++) {
    const phase = (period * i) / steps;
    let cost = 0;
    for (const onset of strong) {
      const rest = (((onset.time - phase) % period) + period) % period;
      cost += Math.min(rest, period - rest);
    }
    if (cost < bestCost) { bestCost = cost; best = phase; }
  }
  return best;
}

/* Период доли: медиана интервалов, уточнённая кратными кандидатами. Берём тот, на котором сильные
   атаки лучше всего ложатся на сетку; при близких оценках — более длинный, то есть четверти, а не восьмые. */
function estimatePeriod(onsets, averageStrength) {
  const intervals = [];
  for (let i = 1; i < onsets.length; i++) {
    const interval = onsets[i].time - onsets[i - 1].time;
    if (interval >= .12 && interval <= 1.2) intervals.push(interval);
  }
  const base = median(intervals, .5);
  if (!(base > 0)) return .5;
  const strong = onsets.filter((onset) => onset.strength >= averageStrength);
  if (!strong.length) return clamp(base, .3, 1.05);
  const candidates = new Set();
  for (let k = 1; k <= 8; k++) { candidates.add(base * k); candidates.add(base / k); }
  let best = clamp(base, .3, 1.05);
  let bestScore = -1;
  for (const candidate of candidates) {
    if (!(candidate >= .3 && candidate <= 1.05)) continue;
    let aligned = 0;
    for (const onset of strong) {
      const rest = ((onset.time % candidate) + candidate) % candidate;
      if (Math.min(rest, candidate - rest) <= candidate * .14) aligned++;
    }
    const score = aligned / strong.length;
    if (score > bestScore + .03) { bestScore = score; best = candidate; }
    else if (score > bestScore - .03 && candidate > best) { best = candidate; }
  }
  return best;
}

/* Сколько звучит атака: уровень сигнала упал ниже доли пика — нота закончилась. */
function sustainLength(level, features, time, limit) {
  const { hop, size, rate } = features;
  const start = Math.max(0, Math.round((time * rate - size * .5) / hop));
  if (start >= level.length) return 0;
  const peak = level[start];
  if (!(peak > 0)) return 0;
  const threshold = peak * .42;
  const stop = Math.min(level.length, start + Math.max(1, Math.round((limit * rate) / hop)));
  for (let i = start + 1; i < stop; i++) {
    if (level[i] < threshold) return ((i - start) * hop) / rate;
  }
  // Звук не утих до следующей ноты — это не удержание, а обычная нота.
  return 0;
}

function makeChart(features, track, duration, difficultyId) {
  const difficulty = DIFFICULTIES[difficultyId] || DIFFICULTIES.normal;
  const { flux, bass, treble, centroid, level, bandLow, bandMid, bandHigh, hop, size, rate } = features;
  const onsets = [];
  for (let i = 3; i < flux.length - 3; i++) {
    const value = flux[i];
    if (value <= 0 || value < flux[i - 1] || value < flux[i + 1]) continue;
    let mean = 0;
    let count = 0;
    for (let j = Math.max(0, i - 22); j < Math.min(flux.length, i + 10); j++) { mean += flux[j]; count++; }
    mean /= Math.max(1, count);
    let variance = 0;
    for (let j = Math.max(0, i - 22); j < Math.min(flux.length, i + 10); j++) variance += (flux[j] - mean) ** 2;
    const deviation = Math.sqrt(variance / Math.max(1, count));
    if (value < mean * 1.12 + deviation * .42 || value < .006) continue;
    const time = (i * hop + size * .5) / rate;
    const last = onsets[onsets.length - 1];
    if (last && time - last.time < .10) {
      if (value > last.strength) {
        last.time = time; last.strength = value; last.bass = bass[i]; last.treble = treble[i]; last.centroid = centroid[i];
        last.low = bandLow[i]; last.mid = bandMid[i]; last.high = bandHigh[i];
      }
      continue;
    }
    onsets.push({ time, strength: value, bass: bass[i], treble: treble[i], centroid: centroid[i], low: bandLow[i], mid: bandMid[i], high: bandHigh[i] });
  }
  const averageStrength = median(onsets.map((onset) => onset.strength), .02);
  const period = estimatePeriod(onsets, averageStrength);
  // Фаза сетки долей: по ней едут тактовые линии и к ней привязываются ноты.
  const beatPhase = gridPhase(onsets, period, averageStrength);
  const minGap = difficultyId === 'expert' ? .105 : difficultyId === 'hard' ? .14 : difficultyId === 'normal' ? .2 : .32;
  // Шаг сетки: лёгкий — доли, средний — полудоли, сложный и эксперт — четверти доли.
  const division = difficultyId === 'easy' ? 1 : difficultyId === 'normal' ? 2 : 4;
  const step = period / division;
  // Ноты привязываем к сетке: атака, не попавшая в долю, отбрасывается — паузы в музыке остаются паузами.
  const grid = new Map();
  for (const onset of onsets) {
    if (onset.time < 2.75 || onset.time > duration - .65) continue;
    const cell = Math.round((onset.time - beatPhase) / step);
    const snapped = beatPhase + cell * step;
    if (Math.abs(onset.time - snapped) > step * .34) continue;
    const current = grid.get(cell);
    if (!current || onset.strength > current.strength) grid.set(cell, { ...onset, time: snapped });
  }
  let cells = [...grid.entries()].sort((a, b) => a[0] - b[0]).map(([, onset]) => onset);
  if (difficulty.density < 1 && cells.length > 4) {
    const target = Math.max(4, Math.ceil(cells.length * difficulty.density));
    cells = [...cells].sort((a, b) => b.strength - a.strength).slice(0, target).sort((a, b) => a.time - b.time);
  }
  const filled = [];
  for (const onset of cells) {
    const last = filled[filled.length - 1];
    if (last && onset.time - last.time < minGap - 1e-6) {
      if (onset.strength > last.strength) filled[filled.length - 1] = onset;
      continue;
    }
    filled.push(onset);
  }
  // Секции песни: четыре такта на окно. В тихих секциях оставляем только сильные атаки —
  // так куплет и припев отличаются по плотности, а паузы не забиваются слабым шумом.
  const sectionSize = Math.max(2.4, period * 16);
  const sections = new Map();
  for (const onset of filled) {
    const key = Math.floor(onset.time / sectionSize);
    sections.set(key, (sections.get(key) || 0) + 1);
  }
  const averageCells = filled.length / Math.max(1, sections.size);
  const sectionDensity = (time) => (sections.get(Math.floor(time / sectionSize)) || 0) / Math.max(1, averageCells);
  const shaped = difficulty.density < 1
    ? filled.filter((onset) => sectionDensity(onset.time) >= .6 || onset.strength >= averageStrength * 1.1)
    : filled;
  let seed = 7919;
  for (const char of String(track.id)) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  const laneCount = difficulty.lanes;
  let previousLane = seed % laneCount;
  // Полосы нормализованы по своим медианам: без этого середина забирает почти всё.
  const medianLow = median(onsets.map((onset) => onset.low), 1e-6) || 1e-6;
  const medianMid = median(onsets.map((onset) => onset.mid), 1e-6) || 1e-6;
  const medianHigh = median(onsets.map((onset) => onset.high), 1e-6) || 1e-6;
  const notes = shaped.map((onset, index) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const next = shaped[index + 1];
    const gap = next ? next.time - onset.time : period;
    // Длительность удержания считаем после раздачи дорожек — она зависит от следующей ноты на той же дорожке.
    const duration = 0;
    // Дорожка по тому, что звучит: бочка — левая, хэты — правая, середина — по высоте тона.
    const low = onset.low / medianLow;
    const mid = onset.mid / medianMid;
    const high = onset.high / medianHigh;
    const total = low + mid + high || 1;
    let lane;
    if (low / total > .5) lane = 0;
    else if (high / total > .5) lane = laneCount - 1;
    else lane = 1 + (Math.floor(onset.centroid / 700) + index) % (laneCount - 2);
    if (lane === previousLane && gap < .2 && index % 3 !== 0) lane = (lane + 1 + (index % (laneCount - 1))) % laneCount;
    previousLane = lane;
    return {
      id: index + 1, lane, time: onset.time, duration,
      strength: onset.strength, chord: false, overdrive: false,
      state: 'pending', judgement: null,
    };
  });
  // Страховка баланса: дорожка с долей меньше 12% простаивает, поэтому отдаём ей самые сильные
  // ноты самой загруженной дорожки.
  const spread = Array.from({ length: laneCount }, () => 0);
  for (const note of notes) spread[note.lane]++;
  const minimum = Math.max(1, Math.round(notes.length * .12));
  for (let lane = 0; lane < laneCount; lane++) {
    if (spread[lane] >= minimum) continue;
    const donor = spread.indexOf(Math.max(...spread));
    const moved = notes.filter((note) => note.lane === donor).sort((a, b) => b.strength - a.strength).slice(0, minimum - spread[lane]);
    for (const note of moved) note.lane = lane;
    spread[lane] += moved.length;
    spread[donor] -= moved.length;
  }
  // Удержания: нота тянется, пока звук не утихнет, но не дольше следующей ноты на этой же дорожке.
  const byLane = new Map();
  for (const note of notes) {
    const list = byLane.get(note.lane) || [];
    list.push(note);
    byLane.set(note.lane, list);
  }
  for (const list of byLane.values()) {
    for (let i = 0; i < list.length; i++) {
      const note = list[i];
      const next = list[i + 1];
      const limit = Math.min(2, Math.max(0, (next ? next.time - note.time : period) - .06));
      if (limit < .18) continue;
      const sounding = sustainLength(level, features, note.time, limit);
      // На мелкой сетке хвосты даём только сильным атакам, иначе они сыплются подряд.
      const strong = division < 4 || note.strength >= averageStrength * 1.1;
      if (sounding >= .18 && strong) note.duration = clamp(sounding, .18, 2);
    }
  }
  // Overdrive — в самых плотных секциях: там его выгоднее включать. Берём первые ноты секции.
  const windowSize = Math.max(3.2, period * 8);
  const buckets = new Map();
  for (const note of notes) {
    const key = Math.floor(note.time / windowSize);
    buckets.set(key, (buckets.get(key) || 0) + 1);
  }
  // Берём не больше трёх самых плотных секций, не подряд, по пять нот в каждой.
  const ranked = [...buckets.entries()].sort((a, b) => b[1] - a[1]).map(([key]) => key).sort((a, b) => a - b);
  const picked = [];
  for (const key of ranked) {
    if (picked.length >= 3) break;
    if (picked.some((chosen) => Math.abs(chosen - key) < 2)) continue;
    picked.push(key);
  }
  const used = new Map();
  for (const note of notes) {
    const key = Math.floor(note.time / windowSize);
    if (!picked.includes(key)) continue;
    const count = used.get(key) || 0;
    if (count >= 5) continue;
    note.overdrive = true;
    used.set(key, count + 1);
  }
  const expandedNotes = [];
  notes.forEach((note, index) => {
    expandedNotes.push(note);
    const chordEvery = difficultyId === 'expert' ? 6 : difficultyId === 'hard' ? 11 : 0;
    if (chordEvery && index % chordEvery === 2 && note.strength > averageStrength * .75 && !note.duration && sectionDensity(note.time) > 1.15) {
      expandedNotes.push({ ...note, lane: (note.lane + 1 + (index % (laneCount - 1))) % laneCount, strength: note.strength * .78, chord: true });
    }
  });
  expandedNotes.forEach((note, index) => { note.id = index + 1; });
  return {
    notes: expandedNotes, bpm: Math.round(60 / period), period, beatPhase, onsets: onsets.length, inferred: 0,
    holds: expandedNotes.filter((n) => n.duration > 0).length,
    overdrive: expandedNotes.filter((n) => n.overdrive).length,
    laneSpread: Array.from({ length: laneCount }, (_, lane) => expandedNotes.filter((n) => n.lane === lane).length),
    sections: sections.size,
    windows: { ...HIT_WINDOWS }, lanes: laneCount, lookahead: 2.15,
    difficulty: difficultyId, scoreScale: 1,
    targetScore: expandedNotes.reduce((total, note, index) => total
      + 1000 * Math.min(4, 1 + Math.floor((index + 1) / 10))
      + (note.duration ? 350 + note.duration * 300 + 300 : 0), 0),
  };
}
