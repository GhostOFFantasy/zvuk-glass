'use strict';
/* Годовые итоги: точный локальный учёт, объединённая аналитика и экран годовой орбиты. */
(function () {
  const COLLECTION_START = new Date(2026, 11, 1, 0, 0, 0).getTime();
  const DAY = 86_400_000;
  const number = new Intl.NumberFormat('ru-RU');
  const dateLong = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  const monthName = new Intl.DateTimeFormat('ru-RU', { month: 'short' });
  const safeId = (value) => String(value || '');
  const localDay = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const trackArtist = (track) => artistsText(track?.artists) || 'Неизвестный исполнитель';
  const image = (item, size = 300) => cover(item, size) || '';
  const exactTime = (ms) => {
    const minutes = Math.floor((ms || 0) / 60000);
    if (minutes < 60) return `${minutes} мин`;
    return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
  };
  const GENRE_NAMES = {
    Soundtrack: 'Саундтреки', Rock: 'Рок', Pop: 'Поп', 'Hip-Hop': 'Хип-хоп',
    'Alternative Rock': 'Альтернативный рок', 'Russian Pop': 'Русская поп-музыка', 'Russian Rap': 'Русский рэп',
    'Russian Rock': 'Русский рок',
  };
  const genreName = (name) => GENRE_NAMES[name] || name;

  function summarize(data) {
    const events = (data.events || []).filter((event) => event.track && event.track.id && Number.isFinite(event.playedMs));
    const tracks = new Map();
    const artists = new Map();
    const releases = new Map();
    const genres = new Map();
    const days = new Map();
    const months = new Map();
    const dayparts = [
      { id: 'night', title: 'Ночь', detail: '00:00–06:00', count: 0, color: '#8e8cff' },
      { id: 'morning', title: 'Утро', detail: '06:00–12:00', count: 0, color: '#ffd39a' },
      { id: 'day', title: 'День', detail: '12:00–18:00', count: 0, color: '#a9ebd6' },
      { id: 'evening', title: 'Вечер', detail: '18:00–00:00', count: 0, color: '#f39eb6' },
    ];
    let exactMs = 0;
    let exactEvents = 0;
    let appEvents = 0;
    let remoteEvents = 0;
    let matchedEvents = 0;

    for (const event of events) {
      const track = event.track;
      const trackId = safeId(track.id);
      const played = new Date(event.playedMs);
      const day = localDay(event.playedMs);
      const month = `${played.getFullYear()}-${String(played.getMonth() + 1).padStart(2, '0')}`;
      const listened = Number.isFinite(event.listenedMs) ? Math.max(0, event.listenedMs) : null;
      const sources = event.sources || [];
      if (sources.includes('app')) appEvents++;
      if (sources.includes('zvuk')) remoteEvents++;
      if (sources.length > 1) matchedEvents++;
      if (listened != null) {
        exactMs += listened;
        exactEvents++;
      }
      days.set(day, (days.get(day) || 0) + 1);
      months.set(month, (months.get(month) || 0) + 1);
      const hour = played.getHours();
      dayparts[hour < 6 ? 0 : hour < 12 ? 1 : hour < 18 ? 2 : 3].count++;

      if (!tracks.has(trackId)) tracks.set(trackId, { id: trackId, track, plays: 0, exactMs: 0, firstMs: event.playedMs, lastMs: 0 });
      const ts = tracks.get(trackId);
      ts.plays++;
      ts.exactMs += listened || 0;
      ts.firstMs = Math.min(ts.firstMs, event.playedMs);
      ts.lastMs = Math.max(ts.lastMs, event.playedMs);

      const artistsOnTrack = track.artists?.length ? track.artists : [{ id: `unknown-${trackId}`, title: 'Неизвестный исполнитель' }];
      for (const artist of artistsOnTrack) {
        const id = safeId(artist.id || artist.title);
        if (!artists.has(id)) artists.set(id, { ...artist, id, plays: 0, firstMs: event.playedMs, tracks: new Set() });
        const item = artists.get(id);
        item.plays++;
        item.firstMs = Math.min(item.firstMs, event.playedMs);
        item.tracks.add(trackId);
      }
      if (track.release?.id) {
        const id = safeId(track.release.id);
        if (!releases.has(id)) releases.set(id, { ...track.release, id, plays: 0 });
        releases.get(id).plays++;
        const names = data.genres?.[id] || [];
        for (const name of names) {
          if (/^unknown$/i.test(name)) continue;
          if (!genres.has(name)) genres.set(name, { id: name, title: name, plays: 0 });
          genres.get(name).plays++;
        }
      }
    }

    const sorter = (a, b) => b.plays - a.plays || (b.exactMs || 0) - (a.exactMs || 0) || (b.lastMs || 0) - (a.lastMs || 0);
    const topTracks = [...tracks.values()].sort(sorter);
    const topArtists = [...artists.values()].sort((a, b) => b.plays - a.plays || b.tracks.size - a.tracks.size || a.firstMs - b.firstMs);
    const topReleases = [...releases.values()].sort((a, b) => b.plays - a.plays);
    const topGenres = [...genres.values()].sort((a, b) => b.plays - a.plays);
    const sortedDays = [...days.keys()].sort();
    let longestStreak = 0;
    let streak = 0;
    let previous = null;
    for (const day of sortedDays) {
      const current = new Date(`${day}T12:00:00`).getTime();
      streak = previous != null && Math.round((current - previous) / DAY) === 1 ? streak + 1 : 1;
      longestStreak = Math.max(longestStreak, streak);
      previous = current;
    }
    const topDay = [...days.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || null;
    const monthRows = [];
    const cursor = new Date(data.period.startMs);
    cursor.setDate(1);
    cursor.setHours(0, 0, 0, 0);
    const end = new Date(data.period.endMs);
    while (cursor < end) {
      const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`;
      const monthStart = cursor.getTime();
      cursor.setMonth(cursor.getMonth() + 1);
      const monthEnd = cursor.getTime();
      const covered = data.period.actualStartMs != null && data.period.actualEndMs != null && monthEnd >= data.period.actualStartMs && monthStart <= data.period.actualEndMs;
      monthRows.push({ key, label: monthName.format(new Date(monthStart)).replace('.', ''), count: months.get(key) || 0, covered });
    }
    const maxMonth = Math.max(1, ...monthRows.map((row) => row.count));
    const newestArtists = [...topArtists].sort((a, b) => b.firstMs - a.firstMs || b.plays - a.plays).slice(0, 4);
    return {
      events,
      plays: events.length,
      uniqueTracks: tracks.size,
      uniqueArtists: artists.size,
      activeDays: days.size,
      longestStreak,
      topTrack: topTracks[0] || null,
      topTracks,
      topArtists,
      topReleases,
      topGenres,
      newestArtists,
      playlist: topTracks.slice(0, 50).map((entry) => entry.track),
      monthRows,
      maxMonth,
      dayparts,
      topDay,
      exactMs,
      exactEvents,
      appEvents,
      remoteEvents,
      matchedEvents,
    };
  }

  // ---------- Точный локальный учёт с 01.12.2026 ----------
  let active = null;
  let lastPos = null;
  let lastTick = 0;
  let lastSave = 0;
  let seeking = false;
  let initialized = false;
  let syncing = false;

  const enabled = () => App.settings?.recapEnabled !== false;
  const collectAllowed = () => enabled() && (!App.demo || Recap._test.collectDemo);
  const sameTrack = (track) => active && track && active.trackId === safeId(track.id);
  const eventSnapshot = () => active && ({
    id: active.id,
    trackId: active.trackId,
    startedMs: active.startedMs,
    lastActiveMs: active.lastActiveMs,
    listenedMs: Math.round(active.listenedMs),
    completed: active.completed,
    source: active.source,
    track: active.track,
  });

  function saveActive(force = false) {
    if (!active?.hasPlayed || active.startedMs < COLLECTION_START || !collectAllowed()) return Promise.resolve(false);
    const now = Date.now();
    if (!force && now - lastSave < 8000) return Promise.resolve(false);
    lastSave = now;
    return window.zvuk.recap.localUpsert(eventSnapshot()).catch(() => false);
  }

  function begin(track) {
    if (!track?.id) return;
    active = {
      id: globalThis.crypto?.randomUUID?.() || `zg-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      trackId: safeId(track.id),
      startedMs: Date.now(),
      lastActiveMs: Date.now(),
      listenedMs: 0,
      completed: false,
      hasPlayed: false,
      source: Player.source?.kind || 'list',
      track: {
        id: safeId(track.id), title: track.title, duration: track.duration, explicit: track.explicit,
        artists: track.artists || [], release: track.release || null,
      },
    };
    lastPos = null;
    lastTick = 0;
  }

  function finish(completed) {
    if (!active) return;
    active.completed = active.completed || Boolean(completed);
    active.lastActiveMs = Date.now();
    saveActive(true);
    active = null;
    lastPos = null;
    lastTick = 0;
  }

  function onState(state) {
    if (!state?.playing) {
      if (active?.hasPlayed) active.lastActiveMs = Date.now();
      saveActive(true);
      lastTick = 0;
      return;
    }
    if (!sameTrack(Player.current)) begin(Player.current);
    if (!active) return;
    if (!active.hasPlayed) {
      active.hasPlayed = true;
      active.startedMs = Date.now();
    }
    active.lastActiveMs = Date.now();
    lastPos = Player.audio.currentTime;
    lastTick = Date.now();
  }

  function onTime() {
    if (!Player.current || !Player.playing) {
      lastPos = Player.audio.currentTime || 0;
      lastTick = Date.now();
      return;
    }
    if (!sameTrack(Player.current)) begin(Player.current);
    if (!active) return;
    const now = Date.now();
    const position = Number(Player.audio.currentTime) || 0;
    if (!active.hasPlayed) {
      active.hasPlayed = true;
      active.startedMs = now;
    }
    if (!seeking && lastPos != null) {
      const delta = position - lastPos;
      const wall = lastTick ? Math.max(0, (now - lastTick) / 1000) : 0.25;
      const plausible = Math.max(1.25, wall * 2.5 + 0.3);
      if (delta >= 0 && delta <= plausible) {
        active.listenedMs += delta * 1000;
        if (delta > 0) active.lastActiveMs = now;
      }
    }
    lastPos = position;
    lastTick = now;
    saveActive(false);
  }

  async function syncRemote() {
    if (syncing || !collectAllowed() || document.hidden) return;
    syncing = true;
    try {
      await window.zvuk.recap.sync();
      await refreshState();
    } catch {
      // Импорт повторится позже; локальное прослушивание при этом не прерывается.
    } finally {
      syncing = false;
    }
  }

  function updateLauncher() {
    const button = document.getElementById('recapLaunch');
    if (!button) return;
    const available = Recap.state?.availableYear || 2026;
    const seen = App.settings?.recapSeen || {};
    button.classList.toggle('fresh', !seen[available]);
    button.classList.toggle('active', App.route?.view === 'recap');
    button.setAttribute('aria-label', `Итоги ${available} года`);
    button.title = `Итоги ${available} года`;
  }

  async function refreshState() {
    try {
      Recap.state = await window.zvuk.recap.state();
      Recap.latestYear = Recap.state.availableYear || 2026;
      updateLauncher();
    } catch {}
  }

  function markSeen(year) {
    const seen = { ...(App.settings.recapSeen || {}) };
    if (seen[year]) return;
    seen[year] = Date.now();
    App.settings.recapSeen = seen;
    window.zvuk.settings.set({ recapSeen: seen });
    updateLauncher();
  }

  function renderLoading(view) {
    view.innerHTML = `<div class="recap-shell"><div class="recap-loading"><span class="recap-loading-orbit"></span><h1>Собираем вашу музыкальную орбиту</h1><p>Объединяем историю Zvuk и статистику приложения без повторов…</p></div></div>`;
  }

  function topTrackMarkup(stats, current = false) {
    const entry = stats.topTrack;
    if (!entry) return '';
    const art = image(entry.track, 700);
    const title = entry.track.title || 'Без названия';
    return `<button class="recap-cosmos" data-recap-play="0" aria-label="Слушать главный трек: ${esc(title)} — ${esc(trackArtist(entry.track))}">
      <span class="recap-cosmos-art" aria-hidden="true">
        <span class="recap-stars"></span><span class="recap-orbit-ring ring-a"></span><span class="recap-orbit-ring ring-b"></span><span class="recap-orbit-ring ring-c"></span>
        <span class="recap-planet${art ? '' : ' empty'}">${art ? `<img src="${esc(art)}" alt="">` : icon('note')}</span>
        <span class="recap-satellite sat-a"></span><span class="recap-satellite sat-b"></span>
      </span>
      <span class="recap-top-track">
        <span class="recap-top-track-copy">
          <span class="recap-top-track-kicker">${current ? 'СЕЙЧАС НА ПЕРВОМ МЕСТЕ' : 'ГЛАВНЫЙ ТРЕК ПЕРИОДА'}</span>
          <strong>${esc(title)}</strong>
          <span class="recap-top-track-meta">${esc(trackArtist(entry.track))} · ${number.format(entry.plays)} ${plural(entry.plays, 'прослушивание', 'прослушивания', 'прослушиваний')}</span>
        </span>
        <span class="recap-top-track-play" aria-hidden="true">${icon('play')}</span>
      </span>
    </button>`;
  }

  function tracksMarkup(stats) {
    const max = Math.max(1, ...stats.topTracks.map((entry) => entry.plays));
    return stats.topTracks.slice(0, 5).map((entry, index) => {
      const art = image(entry.track, 160);
      return `<button class="recap-track" data-recap-play="${index}" aria-label="Слушать ${esc(entry.track.title)} — ${esc(trackArtist(entry.track))}">
        <span class="recap-rank">${String(index + 1).padStart(2, '0')}</span>
        <span class="recap-track-art">${art ? `<img loading="lazy" src="${esc(art)}" alt="">` : icon('note')}</span>
        <span class="recap-track-copy"><strong>${esc(entry.track.title)}</strong><small>${esc(trackArtist(entry.track))}</small><span class="recap-track-meter"><i style="width:${Math.round(entry.plays / max * 100)}%"></i></span></span>
        <span class="recap-play-count"><b>${number.format(entry.plays)}</b><small>${plural(entry.plays, 'запуск', 'запуска', 'запусков')}</small></span>
        <span class="recap-track-action">${icon('play')}</span>
      </button>`;
    }).join('');
  }

  function artistsMarkup(stats) {
    return stats.topArtists.slice(0, 5).map((artist, index) => {
      const art = image(artist, 240);
      return `<button class="recap-artist" data-recap-artist="${esc(artist.id)}" ${artist.id.startsWith('unknown-') ? 'disabled' : ''}>
        <span class="recap-artist-art">${art ? `<img loading="lazy" src="${esc(art)}" alt="">` : icon('mic')}</span>
        <span class="recap-artist-rank">0${index + 1}</span><strong>${esc(artist.title)}</strong>
        <small>${number.format(artist.plays)} ${plural(artist.plays, 'запуск', 'запуска', 'запусков')} · ${artist.tracks.size} ${plural(artist.tracks.size, 'трек', 'трека', 'треков')}</small>
      </button>`;
    }).join('');
  }

  function monthsMarkup(stats) {
    // Месяцы без данных сливаются в один блок: пустая часть года не должна занимать весь график.
    const parts = [];
    let index = 0;
    while (index < stats.monthRows.length) {
      const row = stats.monthRows[index];
      if (row.covered) {
        parts.push(`<div class="recap-month" title="${number.format(row.count)} ${plural(row.count, 'событие', 'события', 'событий')}" aria-label="${esc(row.label)}: ${row.count}">
      <span class="recap-month-value">${number.format(row.count)}</span>
      <span class="recap-month-bar"><i style="height:${Math.max(row.count ? 8 : 2, row.count / stats.maxMonth * 100)}%"></i></span>
      <small>${esc(row.label)}</small>
    </div>`);
        index += 1;
        continue;
      }
      let last = index;
      while (last + 1 < stats.monthRows.length && !stats.monthRows[last + 1].covered) last += 1;
      const span = last - index + 1;
      const range = span > 1 ? `${esc(stats.monthRows[index].label)} — ${esc(stats.monthRows[last].label)}` : esc(row.label);
      parts.push(`<div class="recap-month-gap" style="grid-column:span ${span}" title="Нет доступных данных" aria-label="Нет данных: ${range}"><span>нет данных</span><small>${range}</small></div>`);
      index = last + 1;
    }
    return parts.join('');
  }

  function daypartMarkup(stats) {
    const total = Math.max(1, stats.plays);
    let cursor = 0;
    const stops = stats.dayparts.map((part) => {
      const start = cursor;
      cursor += part.count / total * 100;
      return `${part.color} ${start.toFixed(2)}% ${cursor.toFixed(2)}%`;
    });
    return `<div class="recap-daypart"><div class="recap-daypart-donut" style="background:conic-gradient(${stops.join(',')})"><span><b>${number.format(stats.plays)}</b><small>событий</small></span></div>
      <div class="recap-daypart-list">${stats.dayparts.map((part) => `<div><i style="--part:${part.color}"></i><span><b>${part.title}</b><small>${part.detail}</small></span><strong>${Math.round(part.count / total * 100)}%</strong></div>`).join('')}</div></div>`;
  }

  function coverageMarkup(data) {
    const actualStart = data.period.actualStartMs;
    const actualEnd = data.period.actualEndMs;
    if (actualStart == null || actualEnd == null) return 'Пока нет событий внутри этого периода';
    // Начало — самая ранняя найденная дата, конец — граница периода: последнее событие
    // могло случиться раньше, а период итогов заканчивается первого декабря.
    if (data.period.partial) return `Доступная история: ${dateLong.format(actualStart)} — ${dateLong.format(data.period.endMs)}`;
    return `${dateLong.format(data.period.startMs)} — ${dateLong.format(data.period.endMs)}`;
  }

  function renderData(view, data, stats) {
    const year = data.year;
    const current = data.period.current;
    const lead = current
      ? 'Сезон продолжается: точное время и новые прослушивания появляются здесь автоматически.'
      : data.period.partial
        ? 'Музыка, которая держала вашу орбиту в этом году. Показываем только то, что нашлось в доступной истории — без оценок и двойного счёта.'
        : 'Треки, артисты и привычки, из которых сложилась ваша музыкальная вселенная.';
    const exactCard = stats.exactEvents
      ? `<div class="recap-exact"><span>Точное время в Zvuk Nova</span><strong>${exactTime(stats.exactMs)}</strong><small>Измерено приложением, без оценки по длительности треков</small></div>`
      : `<div class="recap-exact"><span>${current ? `Точное время сезона ${year}` : `Точное время в итогах ${year}`}</span><strong>${current ? 'Сбор уже идёт' : 'Пока нет локальных измерений'}</strong><small>${current ? 'Локальные секунды записываются с 1 декабря 2026' : 'Серверная история Zvuk не содержит фактических секунд'}</small></div>`;
    view.innerHTML = `<div class="recap-shell">
      <nav class="recap-years" aria-label="Годовые итоги"><button class="on" aria-current="page">${year}</button><button data-recap-year="${year === 2026 ? Recap.state?.currentYear || 2027 : 2026}">${year === 2026 ? `Сезон ${Recap.state?.currentYear || 2027}` : 'Итоги 2026'}</button></nav>
      <section class="recap-hero${current ? ' is-current' : ''}">
        <div class="recap-hero-copy">
          <div class="recap-eyebrow"><span></span>ZVUK NOVA · ГОДОВАЯ ОРБИТА</div>
          <h1>${current ? `Сезон ${year}<br><em>формируется</em>` : `Итоги<br><em>${year}</em>`}</h1>
          <p class="recap-lead">${lead}</p>
          <div class="recap-coverage">${icon('clock')}<span>${coverageMarkup(data)}</span></div>
          <div class="recap-actions"><button class="recap-primary" data-recap-main-play ${stats.playlist.length ? '' : 'disabled'}>${icon('play')}${current ? 'Слушать сезон' : 'Слушать итоги'}</button><button class="recap-secondary" data-recap-create ${stats.playlist.length ? '' : 'disabled'}>${icon('playlist')}Создать плейлист</button></div>
        </div>
        ${topTrackMarkup(stats, current)}
        <div class="recap-hero-foot"><span>${current ? 'Обновляется автоматически' : data.period.partial ? 'По доступной истории Zvuk' : 'Период завершён'}</span><span>${number.format(stats.plays)} ${plural(stats.plays, 'прослушивание', 'прослушивания', 'прослушиваний')} · без двойного счёта</span></div>
      </section>
      ${data.warning ? `<div class="recap-warning" role="status">${icon('refresh')}<span>Локальные итоги доступны. Серверная история обновится при следующем подключении.</span></div>` : ''}
      <section class="recap-stat-grid" aria-label="Общая статистика">
        <div><span>Прослушивания</span><strong>${number.format(stats.plays)}</strong><small>${number.format(stats.remoteEvents)} из Zvuk${stats.matchedEvents ? ` · ${number.format(stats.matchedEvents)} совпадений объединено` : ''}</small></div>
        <div><span>Музыкальных миров</span><strong>${number.format(stats.uniqueTracks)}</strong><small>уникальных треков</small></div>
        <div><span>Артистов на орбите</span><strong>${number.format(stats.uniqueArtists)}</strong><small>включая совместные работы</small></div>
        <div><span>Дней с музыкой</span><strong>${number.format(stats.activeDays)}</strong><small>самая длинная серия: ${stats.longestStreak}</small></div>
      </section>
      <section class="recap-panel recap-exact-panel">${exactCard}</section>
      <div class="recap-main-grid">
        <section class="recap-panel recap-top-tracks"><div class="recap-section-head"><div><span>01 / СИЛЬНЕЙШАЯ ГРАВИТАЦИЯ</span><h2>Треки, к которым вы возвращались</h2></div><small>По числу объединённых событий</small></div>${tracksMarkup(stats)}</section>
        <section class="recap-panel recap-top-artists"><div class="recap-section-head"><div><span>02 / ЦЕНТРАЛЬНЫЕ ЗВЁЗДЫ</span><h2>Ваши артисты</h2></div></div><div class="recap-artist-grid">${artistsMarkup(stats)}</div></section>
      </div>
      <div class="recap-secondary-grid">
        <section class="recap-panel recap-months"><div class="recap-section-head"><div><span>03 / РИТМ ПЕРИОДА</span><h2>Музыка по месяцам</h2></div><small>${data.period.partial ? 'Пустые месяцы до начала истории не означают ноль прослушиваний' : 'Все события без повторного счёта'}</small></div><div class="recap-month-chart">${monthsMarkup(stats)}</div></section>
        <section class="recap-panel"><div class="recap-section-head"><div><span>04 / ВАША СТОРОНА СУТОК</span><h2>Когда звучала музыка</h2></div></div>${daypartMarkup(stats)}</section>
      </div>
      <section class="recap-panel recap-genres"><div class="recap-section-head"><div><span>05 / СОЗВЕЗДИЯ ВКУСА</span><h2>${stats.topGenres.length ? 'Жанры вашей орбиты' : 'Новые имена в этой истории'}</h2></div></div>
        ${stats.topGenres.length ? `<div class="recap-genre-list">${stats.topGenres.slice(0, 8).map((genre, index) => `<div><span>0${index + 1}</span><b>${esc(genreName(genre.title))}</b><small>${number.format(genre.plays)} ${plural(genre.plays, 'событие', 'события', 'событий')}</small></div>`).join('')}</div>` : `<div class="recap-new-artists">${stats.newestArtists.map((artist) => `<button data-recap-artist="${esc(artist.id)}" ${artist.id.startsWith('unknown-') ? 'disabled' : ''}><strong>${esc(artist.title)}</strong><small>${number.format(artist.plays)} ${plural(artist.plays, 'запуск', 'запуска', 'запусков')}</small></button>`).join('')}</div>`}
      </section>
      <section class="recap-method"><div><span>Как считаются итоги</span><p>События Zvuk и приложения сопоставляются по треку и интервалу прослушивания. Совпадение становится одной записью; уникальные события каждого источника сохраняются.</p><button data-recap-toggle>${enabled() ? 'Остановить сбор статистики' : 'Возобновить сбор статистики'}</button><button data-recap-refresh>${icon('refresh')}Обновить данные</button></div></section>
    </div>`;
    hydrateIcons(view);
    markSeen(year);
  }

  async function render(view, params = {}) {
    const year = Number(params.year) || Recap.latestYear || 2026;
    renderLoading(view);
    try {
      const data = await window.zvuk.recap.build(year);
      if (!view.isConnected) return;
      const stats = summarize(data);
      Recap.current = { data, stats };
      if (!stats.plays) {
        view.innerHTML = `<div class="recap-shell"><div class="recap-empty">${icon('sparkle')}<h1>Итоги ${year}</h1><p>Внутри этого периода пока нет доступных событий. Для следующего выпуска приложение уже сохраняет новые прослушивания.</p><button class="recap-primary" data-recap-refresh>${icon('refresh')}Проверить снова</button></div></div>`;
        hydrateIcons(view);
      } else renderData(view, data, stats);
      bind(view);
    } catch (error) {
      if (!view.isConnected) return;
      view.innerHTML = `<div class="recap-shell"><div class="recap-empty" role="alert">${icon('note')}<h1>Не удалось собрать итоги</h1><p>${esc(error.message || error)}</p><button class="recap-primary" data-recap-refresh>${icon('refresh')}Повторить</button></div></div>`;
      hydrateIcons(view);
      bind(view);
    }
  }

  function bind(view) {
    view.querySelectorAll('[data-recap-year]').forEach((button) => button.addEventListener('click', () => App.navigate('recap', { year: Number(button.dataset.recapYear) })));
    view.querySelectorAll('[data-recap-refresh]').forEach((button) => button.addEventListener('click', () => render(view, { year: Recap.current?.data.year || yearFromRoute() })));
    view.querySelectorAll('[data-recap-play]').forEach((button) => button.addEventListener('click', () => {
      const stats = Recap.current?.stats;
      if (stats?.playlist.length) Player.playList(stats.playlist, Number(button.dataset.recapPlay), { kind: 'recap', title: `Итоги ${Recap.current.data.year}` });
    }));
    view.querySelector('[data-recap-main-play]')?.addEventListener('click', () => {
      const current = Recap.current;
      if (current?.stats.playlist.length) Player.playList(current.stats.playlist, 0, { kind: 'recap', title: `Итоги ${current.data.year}` });
    });
    view.querySelectorAll('[data-recap-artist]').forEach((button) => button.addEventListener('click', () => {
      if (!button.disabled && button.dataset.recapArtist) App.navigate('artist', { id: button.dataset.recapArtist });
    }));
    view.querySelector('[data-recap-create]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const current = Recap.current;
      if (!current?.stats.playlist.length) return;
      button.disabled = true;
      try {
        const ids = current.stats.playlist.map((track) => track.id);
        await api('createPlaylist', `Итоги ${current.data.year} · Zvuk Nova`, ids);
        await App.loadPlaylists().catch(() => {});
        toast(`Плейлист «Итоги ${current.data.year}» создан`, { iconName: 'check' });
      } catch (error) {
        toast('Не удалось создать плейлист: ' + error.message, { error: true });
      } finally {
        button.disabled = false;
      }
    });
    view.querySelector('[data-recap-toggle]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const value = !enabled();
      button.disabled = true;
      App.settings.recapEnabled = value;
      try {
        await window.zvuk.settings.set({ recapEnabled: value });
        if (button.isConnected) button.textContent = value ? 'Остановить сбор статистики' : 'Возобновить сбор статистики';
        toast(value ? 'Сбор статистики включён' : 'Новые локальные события не будут сохраняться', { iconName: value ? 'check' : 'pause' });
      } finally {
        button.disabled = false;
      }
    });
  }

  function yearFromRoute() {
    return Number(App.route?.params?.year) || Recap.latestYear || 2026;
  }

  const Recap = {
    state: null,
    current: null,
    latestYear: 2026,
    _test: { collectDemo: false, summarize, eventSnapshot: () => eventSnapshot() },
    init() {
      if (initialized) return;
      initialized = true;
      Player.on('track', (track) => {
        finish(false);
        begin(track);
      });
      Player.on('state', onState);
      Player.on('time', onTime);
      Player.on('ended', () => finish(true));
      Player.on('seek', () => {
        lastPos = Player.audio.currentTime;
        lastTick = Date.now();
        saveActive(true);
      });
      Player.audio.addEventListener('seeking', () => {
        seeking = true;
        lastPos = Player.audio.currentTime;
      });
      Player.audio.addEventListener('seeked', () => {
        seeking = false;
        lastPos = Player.audio.currentTime;
        lastTick = Date.now();
      });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) saveActive(true);
      });
      window.addEventListener('beforeunload', () => saveActive(true));
      setInterval(() => saveActive(false), 8000);
      refreshState();
      setTimeout(syncRemote, 12000);
      setInterval(syncRemote, 6 * 60 * 60 * 1000);
      updateLauncher();
    },
    updateLauncher,
    render,
  };
  window.Recap = Recap;
  window.Views.recap = (view, params) => render(view, params);
})();
