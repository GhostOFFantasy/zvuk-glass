'use strict';
/* Связка интерфейса: навигация, коллекция, поиск, панели, плеер, горячие клавиши */
(function () {
  // параметры служебного запуска приходят от Rust-части (раньше — в адресе страницы)
  const params = new URLSearchParams(window.__ZG_ARGS__ || location.search);
  const SCREENSHOT = params.get('screenshot') === '1';

  const App = {
    settings: {},
    profile: null,
    demo: false,
    likes: { track: new Set(), release: new Set(), artist: new Set(), playlist: new Set() },
    playlists: [],
    route: null,
    history: [],
    future: [],
    panel: null,
    lyrics: { trackId: null, data: null, loading: false },
    translation: { on: false, trackId: null, data: null, loading: false, target: null, error: null },
  };
  window.App = App;

  // ======================================================================
  // Запуск и вход
  // ======================================================================
  async function boot() {
    hydrateIcons();
    Clip.bindPlayer();
    App.settings = await window.zvuk.settings.get();
    App.settings.viz = { style: 'bars', color: 'accent', sensitivity: 1, dim: 35, pulse: true, syncVideo: true, ...(App.settings.viz || {}) };
    App.settings.profileLocal = App.settings.profileLocal || {};
    // эффект преломления (SVG-фильтр) на телефоне слишком тяжёл — там только размытое стекло
    document.body.classList.toggle('liquid-on', App.settings.liquidGlass !== false && !window.ZG_MOBILE);
    Custom.init(App.settings);
    setPerformanceMode(App.settings.performanceMode, false);
    sendIcons();
    initUpdates();
    const st = await window.zvuk.auth.state();
    if (st.authorized) start(st);
    else {
      showLogin();
      if (SCREENSHOT && params.get('extra') !== 'accountrecapaudit') setTimeout(() => window.zvuk.screenshotReady(), 1500);
    }
  }

  // ======================================================================
  // Обновления «по воздуху»
  // ======================================================================
  App.update = { state: 'idle' };
  let updHidden = null;
  function initUpdates() {
    const apply = (st) => {
      App.update = st || { state: 'idle' };
      renderUpdateBanner();
      document.dispatchEvent(new CustomEvent('zg:update', { detail: App.update }));
    };
    window.zvuk.update.onStatus(apply);
    window.zvuk.update.state().then(apply).catch(() => {});
  }
  function renderUpdateBanner() {
    const st = App.update;
    let el = $('#updBanner');
    // Плашка живёт на трёх состояниях: найдено обновление, идёт скачивание, готово к установке.
    const show = st.state === 'available' || st.state === 'downloading' || st.state === 'ready';
    if (!show || updHidden === st.version) {
      if (el && !el.classList.contains('out')) {
        el.classList.add('out');
        setTimeout(() => el.remove(), 320);
      }
      return;
    }
    if (el) {
      if (el.dataset.state === st.state) {
        // при скачивании меняется только процент — плашку не пересоздаём
        if (st.state === 'downloading') {
          const span = el.querySelector('.upd-tx span');
          if (span) span.textContent = st.percent ? st.percent + '%' : 'Начинаем…';
        }
        return;
      }
      el.remove();
    }
    el = document.createElement('div');
    el.id = 'updBanner';
    el.className = 'upd-banner glass-menu';
    el.dataset.state = st.state;
    const later = `<button class="upd-x" data-upd="later" title="Позже">${icon('close')}</button>`;
    if (st.state === 'available') {
      el.innerHTML = `<div class="upd-ic">${icon('sparkle')}</div>
      <div class="upd-tx"><b>Доступно обновление ${esc(st.version || '')}</b><span>Скачиваем только по вашему запросу — трафик не тратится зря</span></div>
      <button class="btn small primary" data-upd="download">${icon('refresh')}Скачать</button>
      ${later}`;
    } else if (st.state === 'downloading') {
      el.innerHTML = `<div class="upd-ic">${icon('refresh')}</div>
      <div class="upd-tx"><b>Скачиваем обновление ${esc(st.version || '')}</b><span>${st.percent ? st.percent + '%' : 'Начинаем…'}</span></div>`;
    } else {
      el.innerHTML = `<div class="upd-ic">${icon('sparkle')}</div>
      <div class="upd-tx"><b>Готово обновление ${esc(st.version || '')}</b><span>${window.ZG_MOBILE ? 'Нажмите «Установить» и подтвердите в окне Android' : 'Установится само при выходе — или прямо сейчас'}</span></div>
      <button class="btn small primary" data-upd="install">${icon('refresh')}${window.ZG_MOBILE ? 'Установить' : 'Перезапустить'}</button>
      ${later}`;
    }
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-upd]');
      if (!b) return;
      if (b.dataset.upd === 'install') App.installUpdate();
      else if (b.dataset.upd === 'download') App.downloadUpdate();
      else {
        updHidden = st.version;
        renderUpdateBanner();
      }
    });
    document.body.appendChild(el);
  }
  App.checkUpdates = () => window.zvuk.update.check();
  App.downloadUpdate = () => {
    toast('Скачиваем обновление…', { iconName: 'refresh', ms: 4000 });
    return window.zvuk.update.download();
  };
  App.installUpdate = async () => {
    toast('Устанавливаем обновление…', { iconName: 'refresh', ms: 6000 });
    await window.zvuk.update.install();
  };

  let embeddedAuthBusy = false;
  function setLoginStatus(text, error = false) {
    $('#loginStatus').textContent = text;
    $('.login-origin').classList.toggle('is-error', error);
  }
  function showManualLogin(message = '') {
    if (!SCREENSHOT && !window.ZG_MOBILE) window.zvuk.auth.stopEmbedded();
    $('#loginBrowser').classList.add('hidden');
    $('#loginManual').classList.remove('hidden');
    $('#loginError').textContent = message;
    $('#loginError').classList.toggle('hidden', !message);
  }
  async function openEmbeddedLogin() {
    if (SCREENSHOT || window.ZG_MOBILE) {
      showManualLogin();
      return;
    }
    if (embeddedAuthBusy) return;
    embeddedAuthBusy = true;
    $('#loginManual').classList.add('hidden');
    $('#loginBrowser').classList.remove('hidden');
    $('#loginLoading').classList.remove('hidden');
    $('#loginOriginHost').textContent = 'zvuk.com';
    setLoginStatus('Открываем официальный сайт…');
    const r = await window.zvuk.auth.startEmbedded();
    embeddedAuthBusy = false;
    if (!r.ok) showManualLogin(`Встроенный вход не открылся: ${r.error.message}`);
  }
  function showLogin() {
    $('#app').classList.add('hidden');
    $('#login').classList.remove('hidden');
    Custom.setTrackTheme(null);
    hydrateIcons($('#login'));
    if (SCREENSHOT || window.ZG_MOBILE) showManualLogin();
    else openEmbeddedLogin();
  }
  window.zvuk.auth.onEmbedded((event) => {
    if (!event || !event.state) return;
    if (event.host) $('#loginOriginHost').textContent = event.host;
    if (event.state === 'loading') {
      $('#loginLoading').classList.remove('hidden');
      setLoginStatus('Загружаем официальную страницу…');
    } else if (event.state === 'ready') {
      $('#loginLoading').classList.add('hidden');
      const officialZvuk = event.host === 'zvuk.com' || String(event.host || '').endsWith('.zvuk.com');
      setLoginStatus(event.message || (officialZvuk ? 'Официальный защищённый вход' : 'Подтверждение аккаунта'), Boolean(event.message));
    } else if (event.state === 'blocked') {
      $('#loginLoading').classList.add('hidden');
      setLoginStatus(event.message || 'Страница входа попыталась перейти на чужой домен — переход заблокирован', true);
    } else if (event.state === 'checking') {
      setLoginStatus('Проверяем вход…');
    } else if (event.state === 'success') {
      setLoginStatus('Вход выполнен');
      loginResult({ ok: true, data: event.session });
    }
  });

  async function loginResult(r) {
    if (r.ok) {
      $('#loginError').classList.add('hidden');
      start(r.data);
    } else {
      $('#loginError').textContent = r.error.message;
      $('#loginError').classList.remove('hidden');
    }
  }

  /** Достаёт токен из того, что вставил пользователь: сам токен или весь текст страницы профиля. */
  function extractToken(text) {
    text = String(text || '').trim();
    if (!text) return null;
    try {
      const j = JSON.parse(text);
      const t = j?.result?.profile?.token || j?.result?.token || j?.token;
      if (t) return String(t);
    } catch {}
    const m = text.match(/"token"\s*:\s*"([^"]+)"/) || text.match(/token\s*[:=]\s*"?([A-Za-z0-9._-]{16,})/i);
    if (m) return m[1];
    if (/^[A-Za-z0-9._-]{16,}$/.test(text)) return text;
    return null;
  }

  async function loginWithText(text) {
    const token = extractToken(text);
    if (!token) {
      $('#loginError').textContent = 'Не нашли токен. Скопируйте всё содержимое страницы zvuk.com/api/tiny/profile или только значение token.';
      $('#loginError').classList.remove('hidden');
      return;
    }
    loginResult(await window.zvuk.auth.withToken(token));
  }

  $('#tokenForm').addEventListener('submit', (e) => {
    e.preventDefault();
    loginWithText($('#tokenInput').value);
  });

  let started = false;
  async function start(st) {
    App.profile = st.profile || null;
    App.demo = Boolean(st.demo);
    if (!window.ZG_MOBILE) window.zvuk.auth.stopEmbedded();
    $('#login').classList.add('hidden');
    $('#app').classList.remove('hidden');
    renderProfileChip();
    if (started) {
      navigate('home', {}, { replace: true });
      loadLibrary();
      return;
    }
    started = true;
    hydrateIcons($('#app'));
    hydrateIcons($('#nowPlaying'));
    applySections();
    Player.init(App.settings);
    App.translation.on = Boolean(App.settings.translation);
    bindPlayer();
    Recap.init();
    Ink.start();
    Custom.setTrackTheme(null);
    // Мини-визуализатор на фоне панели плеера
    // 30 кадров/с, обычная чёткость и мягкий стиль — фоновой полоске больше не нужно
    // на телефоне мини-плеер без визуализатора — холст не рисуем вовсе (экономия батареи)
    if (!window.ZG_MOBILE) App.miniViz = Viz.attach($('#miniViz'), { style: 'bars', soft: true, barH: 0.9, bars: 72, maxDpr: 1, fps: 30, glow: false, idle: false, sensitivity: 0.9 });
    updateQualityBadge();
    const saveEq = debounce((eq) => window.zvuk.settings.set({ eq }), 300);
    AudioFX.onChange = (eq) => {
      saveEq(eq);
      $('#plEqBtn').classList.toggle('on', eq.enabled);
    };
    $('#plEqBtn').classList.toggle('on', AudioFX.eq.enabled);
    $('#sbToggle').title = Custom.s.compact ? 'Развернуть панель' : 'Свернуть панель';
    // «Пульс в такт» полосы времени: обновляем переменную только на двух полосах, а не на всём документе
    const seekEls = [$('#seek'), $('#npSeek')];
    let lastBeat = -1;
    Viz.onTick = (V, live) => {
      if (!Custom.s.seekBeat) return;
      const b = live ? Math.round(V.beat * 20) / 20 : 0;
      if (b === lastBeat) return;
      lastBeat = b;
      for (const el of seekEls) el.style.setProperty('--beat', b);
    };

    const route = params.get('route');
    if (route) {
      const [v, ...rest] = route.split(':');
      const arg = rest.join(':');
      const key = v === 'search' ? 'q' : 'id';
      navigate(v, arg ? { [key]: arg } : {}, { replace: true });
    } else navigate('home', {}, { replace: true });

    loadLibrary();
    restoreQueue();
    if (SCREENSHOT) screenshotWhenReady().catch((error) => {
      console.error('SCREENSHOT_FLOW failure', error);
      window.zvuk.screenshotReady(0);
    });
    else setTimeout(() => whatsNew(false), 1400);
  }

  // ======================================================================
  // «Что нового»: плашка после обновления (тексты — changelog.js)
  // ======================================================================
  const verNum = (v) => String(v || '0').split('.').map(Number).reduce((s, n) => s * 1000 + (n || 0), 0);
  async function whatsNew(force, curOverride) {
    const list = window.ZG_CHANGELOG || [];
    const st = curOverride ? null : await window.zvuk.update.state().catch(() => null);
    const cur = curOverride || (st && st.current);
    if (!cur || !list.length) return;
    const seen = App.settings.seenVersion;
    let entries;
    if (force) entries = list.filter((e) => verNum(e.version) <= verNum(cur)).slice(0, 1);
    else {
      if (seen === cur) return;
      App.settings.seenVersion = cur;
      window.zvuk.settings.set({ seenVersion: cur });
      // только что установили (настроек ещё не было) — рассказывать «что нового» не о чем
      if (!seen && App.settings.freshInstall) return;
      // все версии, вышедшие после той, что стояла раньше; если раньше была «бо́льшая» (смена нумерации) — текущая
      entries = list.filter((e) => verNum(e.version) <= verNum(cur) && (!seen || verNum(e.version) > verNum(seen)));
      if (!entries.length) entries = list.filter((e) => e.version === cur);
    }
    if (!entries.length) return;
    $('.wn-back')?.remove();
    const trigger = document.activeElement;
    const back = document.createElement('div');
    back.className = 'wn-back';
    const many = entries.length > 1;
    back.innerHTML = `<div class="wn glass-menu" role="dialog" aria-modal="true" aria-label="Что нового">
        <div class="wn-head">
          <div class="wn-mark">${icon('sparkle')}</div>
          <div class="wn-tt"><div class="wn-kicker">${force ? 'Что нового' : 'Приложение обновлено'}</div><h3>Zvuk Nova ${esc(cur)}</h3></div>
          <button class="icon-btn" data-wn="close" title="Закрыть">${icon('close')}</button>
        </div>
        <div class="wn-list" role="region" aria-label="Список изменений" tabindex="0">${entries
          .map(
            (e) =>
              `${many ? `<div class="wn-ver">Версия ${esc(e.version)}</div>` : ''}${e.items
                .map((it) => `<div class="wn-item"><span class="wn-ic">${icon(it.icon || 'check')}</span><div><b>${esc(it.title)}</b><p>${esc(it.text)}</p></div></div>`)
                .join('')}`,
          )
          .join('')}</div>
        <div class="wn-foot">
          <button class="btn small" data-wn="github">${icon('external')}Все изменения на GitHub</button>
          <button class="btn primary" data-wn="close">Понятно</button>
        </div>
      </div>`;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      back.classList.add('out');
      setTimeout(() => {
        back.remove();
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      }, 260);
    };
    const focus = trapFocus(back, { initial: '[data-wn="close"]', onEscape: close });
    back.addEventListener('mousedown', (e) => e.target === back && close());
    back.addEventListener('click', (e) => {
      const b = e.target.closest('[data-wn]');
      if (!b) return;
      if (b.dataset.wn === 'github') window.zvuk.openZvuk(`https://github.com/GhostOFFantasy/zvuk-glass/releases/tag/v${cur}`);
      close();
    });
    document.body.appendChild(back);
    focus.focus();
  }
  App.whatsNew = (force = true, version) => whatsNew(force, version);

  /** Локальное имя имеет приоритет над именем профиля Zvuk. */
  App.displayName = () => App.settings.profileLocal?.name || App.profile?.name || (App.demo ? 'Гость' : 'Профиль');
  function renderProfileChip() {
    const name = App.displayName();
    $('#profileChip').innerHTML = `<span class="profile-copy"><b>${esc(name)}</b><small>Личное пространство</small></span>`;
  }
  App.renderProfileChip = renderProfileChip;

  // ======================================================================
  // Коллекция и плейлисты
  // ======================================================================
  App.refreshCollection = async () => {
    const c = await api('getCollectionIds');
    App.likes.track = new Set(c.tracks);
    App.likes.release = new Set(c.releases);
    App.likes.artist = new Set(c.artists);
    App.likes.playlist = new Set(c.playlists);
    App.collection = c;
    return c;
  };

  App.loadPlaylists = async () => {
    const c = App.collection || (await App.refreshCollection());
    const list = await api('getPlaylistsShort', c.playlists);
    const own = list.filter((p) => App.isOwnPlaylist(p));
    const other = list.filter((p) => !App.isOwnPlaylist(p));
    App.playlists = [...own, ...other];
    renderSidePlaylists();
    return App.playlists;
  };

  App.isOwnPlaylist = (p) => Boolean(p && App.profile?.id && String(p.userId) === String(App.profile.id));

  async function loadLibrary() {
    if (App.demo) return renderSidePlaylists();
    try {
      await App.refreshCollection();
      refreshLikeButtons();
      await App.loadPlaylists();
    } catch (e) {
      console.warn('library', e);
      if (e.code === 'UNAUTHORIZED') return sessionExpired();
      renderSidePlaylists();
    }
  }

  function renderSidePlaylists() {
    const el = $('#sidePlaylists');
    if (!App.playlists.length) {
      el.innerHTML = `<div class="muted small" style="padding:6px 12px">${App.demo ? 'Войдите, чтобы видеть свои плейлисты' : 'Плейлистов пока нет'}</div>`;
      return;
    }
    el.innerHTML = App.playlists
      .map((p) => {
        const art = playlistArt(p, 96);
        return `<button class="sp-item${App.route?.view === 'playlist' && String(App.route.params.id) === String(p.id) ? ' active' : ''}" data-act="nav" data-view="playlist" data-id="${esc(p.id)}">
        <div class="sp-art">${art || `<div class="tile-art">${icon('playlist')}</div>`}</div>
        <div class="t"><div>${esc(p.title)}</div><div class="s">${App.isOwnPlaylist(p) ? 'Мой плейлист' : 'Плейлист'} · ${p.trackCount ?? 0}</div></div></button>`;
      })
      .join('');
  }

  async function sessionExpired() {
    toast('Сессия Zvuk истекла — войдите заново', { error: true });
    // Даже если команда не дошла, показываем вход: токен уже недействителен.
    const r = await window.zvuk.auth.logout();
    if (r && !r.ok) console.warn('logout:', r.error && r.error.message);
    showLogin();
  }

  // ---------- Лайки ----------
  App.toggleLike = async (type, id) => {
    if (App.demo) return toast('Войдите в аккаунт, чтобы добавлять в коллекцию');
    id = String(id);
    const set = App.likes[type];
    const was = set.has(id);
    was ? set.delete(id) : set.add(id);
    refreshLikeButtons();
    try {
      await api(was ? 'unlike' : 'like', type, id);
      const what = { track: 'Трек', release: 'Альбом', artist: 'Исполнитель', playlist: 'Плейлист' }[type];
      toast(was ? `${what} убран из коллекции` : `${what} добавлен в коллекцию`, { iconName: was ? 'heart' : 'heartFill', ms: 1800 });
      if (type === 'playlist') {
        if (App.collection) {
          const ids = new Set((App.collection.playlists || []).map(String));
          was ? ids.delete(id) : ids.add(id);
          App.collection.playlists = [...ids];
        } else {
          await App.refreshCollection().catch(() => {});
        }
        // Серверная операция уже успешна: ошибка последующего чтения не должна откатывать лайк в UI.
        try { await App.loadPlaylists(); } catch (e) { console.warn('playlist collection refresh', e); }
      }
    } catch (e) {
      was ? set.add(id) : set.delete(id);
      refreshLikeButtons();
      toast('Не получилось: ' + e.message, { error: true });
    }
  };

  function refreshLikeButtons() {
    $$('[data-act="like"]').forEach((b) => {
      const liked = App.likes[b.dataset.type]?.has(String(b.dataset.id));
      b.classList.toggle('liked', Boolean(liked));
      const i = b.querySelector('.i');
      if (i) i.innerHTML = ICONS[liked ? 'heartFill' : 'heart'];
      const label = b.querySelector('span:not(.i)');
      if (label && b.dataset.type === 'artist') label.textContent = liked ? 'В коллекции' : 'В коллекцию';
    });
    const cur = Player.current;
    const liked = cur && App.likes.track.has(String(cur.id));
    for (const b of [$('#plLike'), $('#npLike')]) {
      b.classList.toggle('liked', Boolean(liked));
      b.querySelector('.i').innerHTML = ICONS[liked ? 'heartFill' : 'heart'];
    }
  }

  // ---------- Плейлисты: создание и редактирование ----------
  async function createPlaylist(trackIds = []) {
    if (App.demo) return toast('Войдите в аккаунт, чтобы создавать плейлисты');
    const name = await modal({ title: 'Новый плейлист', input: 'Мой плейлист', okText: 'Создать' });
    if (!name) return;
    try {
      const id = await api('createPlaylist', name, trackIds);
      await App.refreshCollection().catch(() => {});
      await App.loadPlaylists();
      toast(`Плейлист «${name}» создан`, { iconName: 'check' });
      if (id) navigate('playlist', { id });
    } catch (e) {
      toast('Не удалось создать плейлист: ' + e.message, { error: true });
    }
  }

  async function addToPlaylist(pl, tracks) {
    try {
      await api('addTracksToPlaylist', pl.id, tracks.map((t) => t.id));
      api.invalidate('getPlaylist:');
      toast(`Добавлено в «${pl.title}»`, { iconName: 'check' });
      App.loadPlaylists();
    } catch (e) {
      toast('Не удалось добавить: ' + e.message, { error: true });
    }
  }

  async function removeFromPlaylist(playlistId, track) {
    try {
      const p = await window.zvuk.call('getPlaylist', playlistId);
      const ids = p.trackIds.filter((x) => String(x) !== String(track.id));
      await api('updatePlaylist', playlistId, { name: p.title, isPublic: p.isPublic, trackIds: ids });
      api.invalidate('getPlaylist:');
      toast('Трек удалён из плейлиста', { iconName: 'trash' });
      App.loadPlaylists();
      if (App.route?.view === 'playlist') render(true);
    } catch (e) {
      toast('Не удалось удалить: ' + e.message, { error: true });
    }
  }

  async function playlistMenuActions(p) {
    const own = App.isOwnPlaylist(p);
    const items = [
      { label: 'Слушать', icon: 'play', onClick: () => playEntity('playlist', p.id) },
      { label: 'Добавить в очередь', icon: 'addQueue', onClick: async () => Player.addToQueue((await api('getPlaylist', p.id)).tracks) },
      { label: 'Скопировать ссылку', icon: 'link', onClick: () => copyLink(`https://zvuk.com/playlist/${p.id}`) },
    ];
    if (own)
      items.push(
        { sep: true },
        {
          label: 'Переименовать',
          icon: 'edit',
          onClick: async () => {
            const name = await modal({ title: 'Переименовать плейлист', input: p.title, okText: 'Сохранить' });
            if (!name) return;
            try {
              await api('renamePlaylist', p.id, name);
              api.invalidate('getPlaylist:');
              await App.loadPlaylists();
              render(true);
            } catch (e) {
              toast('Не получилось: ' + e.message, { error: true });
            }
          },
        },
        {
          label: 'Удалить плейлист',
          icon: 'trash',
          danger: true,
          onClick: async () => {
            const ok = await modal({ title: 'Удалить плейлист?', text: `«${p.title}» будет удалён из вашего аккаунта Zvuk. Это действие нельзя отменить.`, okText: 'Удалить', danger: true });
            if (!ok) return;
            try {
              await api('deletePlaylist', p.id);
              await App.refreshCollection().catch(() => {});
              await App.loadPlaylists();
              toast('Плейлист удалён', { iconName: 'trash' });
              navigate('playlists', {}, { replace: true });
            } catch (e) {
              toast('Не получилось: ' + e.message, { error: true });
            }
          },
        }
      );
    else
      items.push({ label: App.likes.playlist.has(String(p.id)) ? 'Убрать из коллекции' : 'Добавить в коллекцию', icon: 'heart', onClick: () => App.toggleLike('playlist', p.id) });
    return items;
  }

  function copyLink(url) {
    window.zvuk.clipboard(url);
    toast('Ссылка скопирована', { iconName: 'link', ms: 1600 });
  }

  // ======================================================================
  // Навигация
  // ======================================================================
  const NAV_MAIN = ['home', 'wave', 'search', 'liked', 'albums', 'artists', 'playlists', 'history'];

  let waveOrbitHandle = null;
  let waveOrbitToken = 0;

  function syncWaveTransport() {
    const title = $('#waveTransportTitle');
    if (!title) return;
    const active = Player.source?.kind === 'wave';
    title.textContent = active && Player.playing ? 'Орбита в движении' : active ? 'Орбита на паузе' : 'Запустить орбиту';
  }

  function setWaveFocus(on) {
    const hero = $('.wv-hero');
    const portal = hero?.querySelector('.wv-portal');
    const canvas = $('#waveCosmos');
    const token = ++waveOrbitToken;
    waveOrbitHandle?.stop();
    waveOrbitHandle = null;
    const wasFocused = document.body.classList.contains('wave-focus');
    if (on !== wasFocused) window.zvuk.setFullscreen?.(on);
    document.body.classList.toggle('wave-focus', on);
    if (hero) delete hero.dataset.orbitFallback;
    const focusCover = $('#wvNowSlot .wv-now img');
    if (focusCover && Player.current) focusCover.src = cover(Player.current, on || document.body.classList.contains('theme-orbit') ? 600 : 160);

    const play = $('#waveOrb');
    const slot = $('#wavePlaySlot');
    const normalSlot = hero?.querySelector('.lunar-terminal-play, .wv-zero-play');
    if (on && play && slot) slot.append(play);
    else if (!on && play && normalSlot) normalSlot.append(play);
    else if (!on && play && portal) portal.insertBefore(play, portal.querySelector('.wv-instrument-action'));
    if (canvas?._cosmos) {
      const lunar = Boolean(hero?.classList.contains('lunar-terminal') && !document.body.classList.contains('design-classic'));
      const zeroGravity = Boolean(hero?.classList.contains('zero-gravity') && !document.body.classList.contains('design-classic'));
      const normalStyle = lunar || zeroGravity ? 'none' : document.body.classList.contains('design-classic') ? 'waves' : 'gravity';
      canvas._cosmos.set({ style: on ? 'none' : normalStyle });
      canvas.dataset.scene = on ? 'orbit3d' : lunar ? 'lunar-terminal' : zeroGravity ? 'zero-gravity' : normalStyle;
    }
    const sceneLabel = $('.wv-portal-label');
    if (sceneLabel) sceneLabel.innerHTML = `<span></span>${on ? 'Музыкальные миры' : 'Орбитальная карта'}<span></span>`;
    const sceneSub = $('.wv-portal-sub');
    if (sceneSub) sceneSub.textContent = on ? 'Планета — музыкальный мир · тяните для вращения · двойной клик — сброс' : 'Музыка формирует пространство вокруг вас';
    syncWaveTransport();
    const btn = $('#waveFocusBtn');
    if (btn) {
      btn.innerHTML = `${icon(on ? 'close' : 'fullscreen')}<span>${on ? 'Выйти' : 'Погрузиться'}</span>`;
      btn.title = on ? 'Выйти из полноэкранного погружения (Esc)' : 'Интерактивная орбита на весь экран (Esc — выход)';
      btn.setAttribute('aria-pressed', String(on));
    }
    if (on && hero && !hero._waveFocusMarker) {
      // На корневом уровне fixed-слой не наследует clipping и stacking контента.
      // На исходном месте остаётся маркер для точного восстановления после Esc.
      const marker = document.createComment('wave-focus-home');
      hero.parentNode.insertBefore(marker, hero);
      hero._waveFocusMarker = marker;
      document.body.appendChild(hero);
    }
    if (!on && hero?._waveFocusMarker) {
      const marker = hero._waveFocusMarker;
      if (marker.parentNode) marker.parentNode.insertBefore(hero, marker);
      else hero.remove();
      marker.remove();
      delete hero._waveFocusMarker;
    }
    if (on && hero) {
      $('#scroller').scrollTop = 0;
      // CSS-погружение не переводит WebView2 в отдельный fullscreen-контекст Windows:
      // указатель тачпада продолжает двигаться, а pointer capture остаётся в том же документе.
      import('./galaxy-only.js').then(({ mountOrbit }) => {
        if (token !== waveOrbitToken || !document.body.classList.contains('wave-focus') || !hero.isConnected) return;
        waveOrbitHandle = mountOrbit(hero);
        hero._orbit3d = waveOrbitHandle;
      }).catch((error) => {
        if (token !== waveOrbitToken || !hero.isConnected) return;
        console.warn('Orbit 3D is unavailable; restored the lightweight scene.', error);
        hero.dataset.orbitFallback = 'true';
        hero.querySelectorAll('.wv-3d-stage').forEach((el) => el.remove());
        waveOrbitHandle = null;
        if (play && portal) portal.prepend(play);
        if (canvas?._cosmos) {
          canvas._cosmos.set({ style: 'solar' });
          canvas.dataset.scene = 'solar';
        }
        if (sceneLabel) sceneLabel.innerHTML = '<span></span>Музыкальная вселенная<span></span>';
        if (sceneSub) sceneSub.textContent = 'Центр — старт / пауза · кольцо — путь трека';
        toast('3D-ускорение недоступно — включена лёгкая орбита', { ms: 3500 });
      });
    } else {
      if (hero && document.fullscreenElement === hero) document.exitFullscreen?.().catch(() => {});
      const seek = $('#waveRingSeek');
      if (seek) {
        const duration = Player.audio.duration;
        const enabled = Number.isFinite(duration) && duration > 0 && Boolean(Player.current);
        seek.classList.toggle('available', enabled);
        seek.tabIndex = enabled ? 0 : -1;
        seek.setAttribute('aria-disabled', String(!enabled));
      }
    }
  }
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.body.classList.contains('wave-focus')) setWaveFocus(false);
  });

  function navigate(view, p = {}, { replace = false } = {}) {
    if (!Views[view]) view = 'home';
    // Переход к странице всегда показывает её: полноэкранный плеер сворачивается
    if (window.NP && NP.isOpen) NP.close();
    const sc = $('#scroller');
    if (App.route && !replace) {
      App.route.scroll = sc.scrollTop;
      App.history.push(App.route);
      App.future = [];
    }
    App.route = { view, params: p, scroll: 0 };
    render();
  }
  App.navigate = navigate;
  App.rerender = () => render(true);

  function goBack() {
    if (!App.history.length) return;
    App.route.scroll = $('#scroller').scrollTop;
    App.future.push(App.route);
    App.route = App.history.pop();
    render(false, App.route.scroll);
  }
  function goForward() {
    if (!App.future.length) return;
    App.route.scroll = $('#scroller').scrollTop;
    App.history.push(App.route);
    App.route = App.future.pop();
    render(false, App.route.scroll);
  }

  const ROUTE_NAMES = {
    home: 'Главная', wave: 'Музыкальная орбита', pulse: 'Синхронизация', popular: 'Популярное', search: 'Поиск',
    visualizer: 'Визуализатор', equalizer: 'Эквалайзер', liked: 'Любимые треки', albums: 'Альбомы', artists: 'Исполнители',
    playlists: 'Плейлисты', history: 'История', recap: 'Итоги года', settings: 'Настройки', artist: 'Исполнитель', release: 'Релиз', playlist: 'Плейлист',
  };
  let renderSeq = 0;
  async function render(keepScroll = false, restoreScroll = 0) {
    const seq = ++renderSeq;
    const sc = $('#scroller');
    const prevScroll = sc.scrollTop;
    const old = $('#view');
    // Сначала останавливаем WebGL и возвращаем кнопку в исходный слот, затем заменяем страницу.
    if (document.body.classList.contains('wave-focus')) setWaveFocus(false);
    // сцена визуализатора держит клип YouTube и анимацию — освобождаем её вместе со старым экраном
    if (Views._vizScene) {
      Views._vizScene.destroy();
      Views._vizScene = null;
    }
    if (Views._pulse) {
      Views._pulse.destroy();
      Views._pulse = null;
    }
    const view = document.createElement('div');
    view.className = 'view' + (keepScroll ? '' : ' enter');
    view.id = 'view';
    view.dataset.page = App.route.view;
    view.setAttribute('aria-busy', 'true');
    document.body.dataset.route = App.route.view;
    old.replaceWith(view);
    sc.scrollTop = keepScroll ? prevScroll : 0;
    const { view: v, params: p } = App.route;
    if (v !== 'wave') setWaveFocus(false);
    updateNav();
    if (v !== 'release' && v !== 'artist' && v !== 'playlist') App.setPageTheme(null);
    $('#btnBack').disabled = !App.history.length;
    $('#btnFwd').disabled = !App.future.length;
    if (v === 'search') $('#searchInput').value = p.q || '';
    try {
      await Views[v](view, p);
    } catch (e) {
      console.error(e);
      if (e.code === 'UNAUTHORIZED') return sessionExpired();
      if (seq === renderSeq) view.innerHTML = `<div class="empty" role="alert">${icon('note')}<div>${esc(e.message)}</div><button class="btn" data-act="reload-view">Повторить</button></div>`;
    }
    if (seq !== renderSeq) return;
    view.setAttribute('aria-busy', 'false');
    if (!view.querySelector('[role="alert"]')) {
      const title = view.querySelector('h1')?.textContent.replace(/\s+/g, ' ').trim() || ROUTE_NAMES[v] || v;
      announce(`Страница загружена: ${title}`);
    }
    if (restoreScroll) requestAnimationFrame(() => (sc.scrollTop = restoreScroll));
    else if (keepScroll) sc.scrollTop = prevScroll;
    UI.virtualize?.(view);
    UI.warmImages?.(view);
    markPlayingRows();
    syncShelfMasks(view);
  }

  // Маска у края полки показывает, что справа есть ещё карточки.
  function syncShelfMask(sh) {
    if (!sh || !sh.classList) return;
    sh.classList.toggle('has-more', sh.scrollWidth - sh.clientWidth - sh.scrollLeft > 4);
    sh.classList.toggle('at-start', sh.scrollLeft > 4);
  }
  function syncShelfMasks(root) {
    (root || document).querySelectorAll('.shelf').forEach(syncShelfMask);
  }
  $('#view')?.addEventListener('scroll', (event) => syncShelfMask(event.target), { capture: true, passive: true });

  function updateNav() {
    const v = App.route?.view;
    $$('.sidebar .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
    Recap.updateLauncher();
    revealActiveNav();
    moveIndicator();
    // список плейлистов не перерисовываем — только отмечаем открытый
    const pid = v === 'playlist' ? String(App.route.params.id) : null;
    $$('#sidePlaylists .sp-item').forEach((b) => b.classList.toggle('active', b.dataset.id === pid));
  }
  // Показываем активный пункт, если он оказался за краем прокручиваемой области.
  function revealActiveNav() {
    const sc = $('#sidebarScroll');
    const active = $(`.sidebar .nav-item[data-view="${App.route?.view}"]`);
    if (!sc || !active || !sc.contains(active)) return;
    const sr = sc.getBoundingClientRect();
    const ar = active.getBoundingClientRect();
    if (ar.top < sr.top) sc.scrollTop -= sr.top - ar.top + 8;
    else if (ar.bottom > sr.bottom) sc.scrollTop += ar.bottom - sr.bottom + 8;
  }
  function moveIndicator() {
    const v = App.route?.view;
    const active = $(`.sidebar .nav-item[data-view="${v}"]`);
    const ind = $('#navIndicator');
    const section = active?.closest('[data-sec-body]')?.dataset.secBody;
    const hiddenSec = section && $('#sidebar').classList.contains(`sec-${section}-off`) && !document.body.classList.contains('compact-sidebar');
    if (active && !hiddenSec) {
      const sb = $('#sidebarScroll').getBoundingClientRect();
      const r = active.getBoundingClientRect();
      ind.style.transform = `translateY(${r.top - sb.top + $('#sidebarScroll').scrollTop}px)`;
      ind.style.opacity = '1';
    } else ind.style.opacity = '0';
  }
  window.addEventListener('resize', debounce(updateNav, 100));
  let navScrollRaf = 0;
  $('#sidebarScroll')?.addEventListener('scroll', () => {
    if (navScrollRaf) return;
    navScrollRaf = requestAnimationFrame(() => {
      navScrollRaf = 0;
      moveIndicator();
    });
  }, { passive: true });

  // ---------- Сворачиваемые разделы боковой панели ----------
  const SEC_KEY = 'zg.sections';
  const secState = () => {
    try {
      return JSON.parse(localStorage.getItem(SEC_KEY) || '{}');
    } catch {
      return {};
    }
  };
  function applySections() {
    const s = secState();
    for (const sec of ['main', 'lib', 'pl']) $('#sidebar').classList.toggle(`sec-${sec}-off`, Boolean(s[sec]));
    $$('.sec-toggle').forEach((b) => {
      const collapsed = Boolean(s[b.dataset.sec]);
      b.title = collapsed ? 'Развернуть' : 'Свернуть';
      b.setAttribute('aria-expanded', String(!collapsed));
    });
  }
  function toggleSection(sec) {
    const s = secState();
    s[sec] = !s[sec];
    localStorage.setItem(SEC_KEY, JSON.stringify(s));
    applySections();
    followIndicator();
  }
  /** Индикатор активного пункта следует за анимацией (сворачивание разделов, смена ширины панели). */
  function followIndicator(ms = 520) {
    const t0 = performance.now();
    const ind = $('#navIndicator');
    ind.style.transition = 'opacity 0.3s ease';
    const follow = () => {
      moveIndicator();
      if (performance.now() - t0 < ms) requestAnimationFrame(follow);
      else ind.style.transition = '';
    };
    follow();
  }
  /**
   * Сворачивание боковой панели без перекладки всей страницы на каждом кадре:
   * панель на время анимации «всплывает» поверх контента и меняет только свою ширину,
   * а основная область перестраивается один раз — под панелью, где этого не видно.
   */
  let sbBusy = false;
  function toggleCompact() {
    if (sbBusy) return;
    const toCompact = !Custom.s.compact;
    const sb = $('#sidebar');
    const body = document.body;
    const done = () => {
      $('#sbToggle').title = Custom.s.compact ? 'Развернуть панель' : 'Свернуть панель';
      moveIndicator();
    };
    if (Custom.s.reduceMotion) {
      Custom.set({ compact: toCompact });
      return done();
    }
    sbBusy = true;
    const main = $('#main');
    const r = sb.getBoundingClientRect();
    const mainLeft0 = main.getBoundingClientRect().left;
    const cs = getComputedStyle($('#app'));
    const target = parseFloat(cs.getPropertyValue(toCompact ? '--sb-compact' : '--sb-full')) || (toCompact ? 78 : 258);
    const ease = getComputedStyle(document.documentElement).getPropertyValue('--ease').trim() || 'cubic-bezier(0.22, 1, 0.36, 1)';
    const DUR = 380;
    // 1) панель «всплывает» поверх и держит прежнюю ширину
    Object.assign(sb.style, { left: r.left + 'px', top: r.top + 'px', height: r.height + 'px', width: r.width + 'px', transition: 'none' });
    body.classList.add('sb-anim');
    // 2) сетка сразу переходит в новое состояние — основная область перестраивается один раз
    Custom.set({ compact: toCompact });
    const dx = mainLeft0 - main.getBoundingClientRect().left;
    sb.getBoundingClientRect();
    sb.style.transition = `width ${DUR}ms ${ease}`;
    // 3) основная область визуально стоит на прежнем месте и едет вместе с краем панели (только transform)
    main.style.transform = `translateX(${dx}px)`;
    requestAnimationFrame(() => {
      sb.style.width = target + 'px';
      main.style.transition = `transform ${DUR}ms ${ease}`;
      main.style.transform = 'translateX(0)';
    });
    followIndicator(DUR + 40);
    setTimeout(() => {
      body.classList.remove('sb-anim');
      for (const p of ['left', 'top', 'height', 'width', 'transition']) sb.style.removeProperty(p);
      main.style.removeProperty('transform');
      main.style.removeProperty('transition');
      sbBusy = false;
      done();
    }, DUR + 30);
  }

  // ---------- Тема страницы и фона ----------
  App.heroColor = (item) => {
    const t = themeFromPalette(palette(item));
    return t ? t.c1 : 'var(--c1)';
  };
  App.setPageTheme = () => {}; // фон определяется текущим треком

  let bgFlip = false;
  let bgSrc = '';
  function setBackground(t) {
    // для размытого фона хватает крошечной картинки: растянутая, она уже мягкая, а размытие дешевле
    const src = cover(t, 96);
    if (src && src !== bgSrc) {
      bgSrc = src;
      const pre = new Image();
      pre.onload = () => {
        bgFlip = !bgFlip;
        const on = bgFlip ? $('#bgArtA') : $('#bgArtB');
        const off = bgFlip ? $('#bgArtB') : $('#bgArtA');
        on.style.backgroundImage = `url("${src}")`;
        on.classList.add('on');
        off.classList.remove('on');
        $('#npBg').style.backgroundImage = `url("${src}")`;
        const vb = $('#vizBg');
        if (vb) vb.style.backgroundImage = `url("${src}")`;
      };
      pre.src = src;
    }
    Custom.setTrackTheme(themeFromPalette(palette(t)));
  }

  // ======================================================================
  // Воспроизведение сущностей
  // ======================================================================
  async function playEntity(kind, id) {
    try {
      if (kind === 'release') {
        const r = await api('getRelease', id);
        const tracks = (r.tracks || []).map((t) => ({ ...t, release: t.release || { id: r.id, title: r.title, image: r.image } }));
        Player.playList(tracks, 0, { kind: 'list', title: r.title });
      } else if (kind === 'playlist') {
        const p = await api('getPlaylist', id);
        if (!p.tracks.length) return toast('Плейлист пуст');
        Player.playList(p.tracks, 0, { kind: 'list', title: p.title });
      } else if (kind === 'artist') {
        const [a, tracks] = await Promise.all([api('getArtistsShort', [id]).then((r) => r[0]).catch(() => null), api('getArtistTracks', id, 100)]);
        if (!tracks.length) return toast('У исполнителя нет треков');
        Player.playList(tracks, 0, { kind: 'list', title: a?.title || tracks[0].artists?.[0]?.title || 'Исполнитель' });
      } else if (kind === 'wave') {
        startEditorialWave(id);
      } else if (kind === 'liked') {
        navigate('liked');
      }
    } catch (e) {
      toast('Не удалось запустить: ' + e.message, { error: true });
    }
  }

  // Дрейф фоновых пятен выполняется композитором, без пересчёта CSS-стилей каждую кадровую метку.
  // WAAPI сохраняет те же ключевые кадры и длительности; при отказе API остаётся исходный CSS-вариант.
  let ambientAnimations = [];
  let ambientReady = false;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  function syncAmbientMotion() {
    const classes = document.body.classList;
    const stopped = reducedMotion.matches || document.hidden || ['reduce-motion', 'perf-eco', 'design-classic', 'no-blobs', 'win-hidden'].some((name) => classes.contains(name));
    for (const animation of ambientAnimations) {
      if (stopped && animation.playState === 'running') animation.pause();
      else if (!stopped && animation.playState === 'paused') animation.play();
    }
  }
  function initAmbientMotion() {
    if (ambientReady) return syncAmbientMotion();
    const blobs = [...document.querySelectorAll('.blob')];
    if (!blobs.length || typeof blobs[0].animate !== 'function') return;
    const specs = [];
    for (const element of blobs) {
      const cssAnimation = element.getAnimations().find((animation) => /^drift[123]$/.test(animation.animationName || ''));
      if (!cssAnimation?.effect) return;
      specs.push({ element, frames: cssAnimation.effect.getKeyframes(), timing: cssAnimation.effect.getTiming(), currentTime: cssAnimation.currentTime || 0 });
    }
    ambientReady = true;
    document.body.classList.add('waapi-blobs');
    ambientAnimations = specs.map(({ element, frames, timing, currentTime }) => {
      const animation = element.animate(frames, timing);
      animation.currentTime = currentTime;
      return animation;
    });
    const observer = new MutationObserver(syncAmbientMotion);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    document.addEventListener('visibilitychange', syncAmbientMotion);
    reducedMotion.addEventListener('change', syncAmbientMotion);
    syncAmbientMotion();
  }

  // Вкладка ушла в фон: паузим CSS-анимации пятен и звёзд (страховка на случай, если WAAPI не подхватился)
  document.addEventListener('visibilitychange', () => document.body.classList.toggle('doc-hidden', document.hidden));

  function setPerformanceMode(mode, persist = true) {
    if (mode === 'high') mode = 'full';
    if (mode === 'balanced') mode = 'auto';
    if (!['auto', 'full', 'eco'].includes(mode)) mode = 'auto';
    App.settings.performanceMode = mode;
    document.body.classList.remove('perf-balanced');
    document.body.classList.toggle('perf-full', mode === 'full');
    document.body.classList.toggle('perf-eco', mode === 'eco');
    if (persist) window.zvuk.settings.set({ performanceMode: mode });
    initAmbientMotion();
    window.dispatchEvent(new CustomEvent('zg:performance', { detail: { mode } }));
  }
  App.setPerformanceMode = setPerformanceMode;

  function startMyWave() {
    const opts = UI.waveOptions();
    const world = OrbitWorlds.get(App.settings.wave?.world);
    Player.startEndless({
      kind: 'wave',
      title: `Орбита · ${world.name}`,
      params: { opts },
      fetchMore: () => window.zvuk.call('personalWave', 10, opts),
    });
  }
  function startWaveWorld(id) {
    const world = OrbitWorlds.get(id);
    if (App.settings.wave?.world === world.id && Player.source?.kind === 'wave' && Player.current) {
      if (!Player.playing) Player.toggle();
      return;
    }
    const w = OrbitWorlds.settings(world.id);
    App.settings.wave = w;
    window.zvuk.settings.set({ wave: w });
    const summary = $('#waveSummary');
    if (summary && !summary.closest('.zero-gravity')) summary.textContent = UI.waveSummary(w);
    Views._waveTune?.(w);
    startMyWave();
    toast(`${world.name} · ${world.short}`, { iconName: world.icon, ms: 2800 });
  }
  document.addEventListener('orbit-world', (e) => startWaveWorld(e.detail?.id));
  async function startEditorialWave(id) {
    let title = 'Волна';
    try {
      title = (await api('getWaves', [String(id)]))[0]?.title || title;
    } catch {}
    const fetchMore = async () => {
      const parts = await Promise.allSettled([window.zvuk.call('waveContent', id), window.zvuk.call('waveContent', id)]);
      return parts.flatMap((p) => (p.status === 'fulfilled' ? p.value : []));
    };
    Player.startEndless({ kind: 'ewave', title, params: { id }, fetchMore });
    toast(`Включена волна «${title}»`, { iconName: 'wave', ms: 2000 });
  }
  function startRadio(type, id, title) {
    let cursor = 0;
    Player.startEndless({
      kind: 'radio',
      title: `Радио: ${title}`,
      params: { type, id, title },
      fetchMore: async () => {
        const r = await window.zvuk.call('radio', type, id, cursor);
        cursor = r.cursor || cursor + r.tracks.length;
        return r.tracks;
      },
    });
    toast(`Радио «${title}»`, { iconName: 'radio', ms: 2000 });
  }

  function restoreQueue() {
    const d = Player.restore();
    if (!d) return;
    const s = d.source || {};
    let source = { kind: 'list', title: s.title || '' };
    if (s.kind === 'wave') source = { kind: 'wave', title: 'Музыкальная орбита', params: s.params, fetchMore: () => window.zvuk.call('personalWave', 10, s.params?.opts || {}) };
    else if (s.kind === 'radio' && s.params) {
      let cursor = 0;
      source = { kind: 'radio', title: s.title, params: s.params, fetchMore: async () => { const r = await window.zvuk.call('radio', s.params.type, s.params.id, cursor); cursor = r.cursor || cursor + r.tracks.length; return r.tracks; } };
    } else if (s.kind === 'ewave' && s.params) {
      source = { kind: 'ewave', title: s.title, params: s.params, fetchMore: () => window.zvuk.call('waveContent', s.params.id) };
    }
    Player.cue(d.queue, d.index, d.pos, source);
  }

  // ======================================================================
  // Привязка плеера к интерфейсу
  // ======================================================================
  let seekUI, npSeekUI, volUI, npVolUI;
  function syncTrackPlayIcons(force = false) {
    const playing = force === true || Player.playing;
    document.querySelectorAll('.tr[data-track]').forEach((row) => {
      const current = Player.current && String(Player.current.id) === String(row.dataset.track);
      row.classList.toggle('playing', current);
      const icon = row.querySelector('[data-play-icon]');
      if (icon) icon.innerHTML = current && playing ? ICONS.pause : ICONS.play;
    });
  }
  function bindPlayer() {
    Player.on('track', syncTrackPlayIcons);
    Player.on('state', syncTrackPlayIcons);
    // Телефон: мини-плеер внизу — по нажатию на него (кроме кнопок) открывается полноэкранный плеер
    $('#player').addEventListener('click', (e) => {
      if (window.ZG_MOBILE && !e.target.closest('button, .slider, a, .lnk')) openNowPlaying();
    });
    seekUI = slider($('#seek'), {
      onInput: (v) => {
        const d = Player.audio.duration || Player.current?.duration || 0;
        $('#plCur').textContent = fmtTime(v * d);
        seekUI.setForce(v);
      },
      onCommit: (v) => Player.seek(v * (Player.audio.duration || 0)),
    });
    npSeekUI = slider($('#npSeek'), {
      onInput: (v) => {
        const d = Player.audio.duration || Player.current?.duration || 0;
        $('#npCur').textContent = fmtTime(v * d);
        npSeekUI.setForce(v);
      },
      onCommit: (v) => Player.seek(v * (Player.audio.duration || 0)),
    });
    // Громкость: полоска в панели плеера и такая же в полноэкранном плеере
    const volSlider = (el) => {
      const ui = slider(el, {
        onInput: (v) => {
          Player.volume = v;
          Player.muted = false;
          Player._applyVolume();
          ui.setForce(v); // во время перетаскивания set() пропускается — двигаем полоску сами
        },
        onCommit: (v) => Player.setVolume(v),
      });
      el.addEventListener('wheel', (e) => {
        e.preventDefault();
        Player.setVolume(Player.volume + (e.deltaY < 0 ? 0.05 : -0.05));
      });
      return ui;
    };
    volUI = volSlider($('#vol'));
    npVolUI = volSlider($('#npVol'));
    Views._bindWaveVolume = () => {
      const el = $('#waveVol');
      if (!el) return;
      if (!el._volUI) el._volUI = volSlider(el);
      el._volUI.setForce(Player.muted ? 0 : Player.volume);
    };
    Views._bindWaveVolume();
    Views._bindWaveSeek = () => {
      const el = $('#waveSeek');
      if (!el) return;
      if (!el._seekUI) {
        const ui = slider(el, {
          onInput: (v) => {
            const d = Player.audio.duration || Player.current?.duration || 0;
            $('#waveSeekCur').textContent = fmtTime(v * d);
            ui.setForce(v);
          },
          onCommit: (v) => Player.seek(v * (Player.audio.duration || Player.current?.duration || 0)),
        });
        el._seekUI = ui;
      }
      const d = Player.audio.duration || Player.current?.duration || 0;
      el._seekUI.setForce(d ? (Player.audio.currentTime || 0) / d : 0);
      $('#waveSeekCur').textContent = fmtTime(Player.audio.currentTime || 0);
      $('#waveSeekDur').textContent = fmtTime(d);
    };
    Views._bindWaveSeek();

    Player.on('track', (t) => {
      $('#plTitle').innerHTML = t.release ? `<span class="lnk" role="link" tabindex="0" data-act="nav" data-view="release" data-id="${esc(t.release.id)}" aria-label="Открыть релиз: ${esc(t.release.title)}">${esc(t.title)}</span>` : esc(t.title);
      $('#plArtist').innerHTML = artistsLinks(t.artists);
      const c = cover(t, 200);
      $('#plCover').src = c;
      $('#npTitle').textContent = t.title;
      $('#npArtist').innerHTML = artistsLinks(t.artists);
      const meta = $('.np-meta');
      meta.classList.remove('swap');
      void meta.offsetWidth;
      meta.classList.add('swap');
      setBackground(t);
      refreshLikeButtons();
      markPlayingRows();
      App.lyrics = { trackId: null, data: null, loading: false };
      translationSerial++;
      App.translation.trackId = null;
      App.translation.sourceKey = null;
      App.translation.data = null;
      App.translation.loading = false;
      App.translation.error = null;
      if (App.panel === 'lyrics' || lyricsInNp()) loadLyrics();
      if (App.panel === 'queue') renderQueue();
      if (App.route?.view === 'wave') Views._waveNow();
      if (npOpen()) NP.render();
      Views._vizTrack && Views._vizTrack(t);
      NP.trackChanged(t);
      Clip.trackChanged();
      ClipOffer.trackChanged(t);
    });
    Player.on('stream', updateQualityBadge);
    Player.on('state', ({ playing }) => {
      const ic = ICONS[playing ? 'pause' : 'play'];
      $('#plPlay .i').innerHTML = ic;
      $('#npPlay .i').innerHTML = ic;
      $('#plEq').style.display = playing ? 'flex' : 'none';
      const vp = $('#vizPlay .i');
      if (vp) vp.innerHTML = ic;
      const orb = $('#waveOrb');
      if (orb) {
        const wavePlaying = playing && Player.source?.kind === 'wave';
        orb.classList.toggle('playing', wavePlaying);
        orb.querySelector(':scope > .i').innerHTML = ICONS[wavePlaying ? 'pause' : 'play'];
        const label = orb.querySelector(':scope > .wv-play-label');
        if (label) label.textContent = wavePlaying ? 'Пауза' : 'Слушать';
      }
      syncWaveTransport();
    });
    Player.on('time', ({ cur, dur, buf }) => {
      const v = dur ? cur / dur : 0;
      seekUI.set(v, buf);
      $('#plCur').textContent = fmtTime(cur);
      $('#plDur').textContent = fmtTime(dur);
      const waveSeek = $('#waveSeek');
      if (waveSeek?._seekUI) {
        waveSeek._seekUI.set(v, buf);
        $('#waveSeekCur').textContent = fmtTime(cur);
        $('#waveSeekDur').textContent = fmtTime(dur);
      }
      if (npOpen()) {
        npSeekUI.set(v, buf);
        $('#npCur').textContent = fmtTime(cur);
        $('#npDur').textContent = fmtTime(dur);
      }
      syncLyrics(cur);
    });
    Player.on('queue', debounce(() => {
      if (App.panel === 'queue') renderQueue();
      if (App.route?.view === 'wave') Views._waveNow();
      if (npOpen()) NP.render();
    }, 60));
    Player.on('modes', renderModes);
    Player.on('volume', ({ volume, muted }) => {
      const v = muted ? 0 : volume;
      volUI.setForce(v);
      npVolUI.setForce(v);
      const ic = ICONS[muted || volume === 0 ? 'vol0' : volume < 0.5 ? 'vol1' : 'vol2'];
      $('#plVolBtn .i').innerHTML = ic;
      $('#npVolBtn .i').innerHTML = ic;
      $('#npVolVal').textContent = Math.round(v * 100) + '%';
      Views._bindWaveVolume?.();
      $('#waveVol')?._volUI?.setForce(v);
      const waveVolIcon = $('#waveVolBtn .i');
      if (waveVolIcon) waveVolIcon.innerHTML = ic;
      const waveVolVal = $('#waveVolVal');
      if (waveVolVal) waveVolVal.textContent = Math.round(v * 100) + '%';
    });
    Player.on('empty', () => startMyWave());
    Player.on('loading', (on) => document.body.classList.toggle('loading', on));
    // Кнопки на миниатюре (Windows), в уведомлении, на экране блокировки и гарнитуре (Android)
    window.zvuk.player.onCommand((cmd) => {
      cmd = String(cmd || '');
      if (cmd === 'toggle') Player.toggle();
      else if (cmd === 'next') Player.next();
      else if (cmd === 'prev') Player.prev();
      else if (cmd === 'play') !Player.playing && Player.toggle();
      else if (cmd === 'pause') Player.playing && Player.toggle();
      else if (cmd.startsWith('seek:')) Player.seek(parseFloat(cmd.slice(5)) || 0);
    });
    // Свёрнутое окно ничего не рисует: визуализатор, клип, видео-обои и анимации встают, музыка играет
    window.zvuk.onHidden((hidden) => {
      document.body.classList.toggle('win-hidden', hidden);
      Viz.setHidden(hidden);
      waveOrbitHandle?.setHidden(hidden);
      Clip.hidden = hidden;
      const vid = $('#bgVideo');
      if (vid && vid.getAttribute('src')) hidden ? vid.pause() : vid.play().catch(() => {});
    });
    renderModes();
    Player._applyVolume();
  }

  // ---------- Значок качества (кликабельный) ----------
  const Q_LABEL = { flac: 'FLAC', high: '320', mid: '128' };
  const Q_NAME = { flac: 'FLAC — без потерь', high: 'MP3 320 кбит/с', mid: 'MP3 128 кбит/с' };
  function updateQualityBadge() {
    const b = $('#plQuality');
    const s = Player.stream;
    b.classList.toggle('preview', Boolean(s && s.preview));
    if (s && s.preview) {
      b.textContent = 'ПРЕВЬЮ';
      b.title = 'Доступен только фрагмент трека · нажмите, чтобы выбрать качество';
    } else {
      const q = s ? s.quality : Player.quality;
      b.textContent = Q_LABEL[q] || 'FLAC';
      b.title = `${Q_NAME[q]}${s && s.quality !== Player.quality ? ` (выбрано: ${Q_NAME[Player.quality]}, у трека нет)` : ''} · нажмите, чтобы сменить`;
    }
  }
  function setQuality(q) {
    Player.setQuality(q);
    App.settings.quality = q;
    window.zvuk.settings.set({ quality: q });
    $$('[data-act="quality"]').forEach((b) => b.classList.toggle('on', b.dataset.q === q));
    updateQualityBadge();
    toast('Качество: ' + Q_NAME[q], { iconName: 'check', ms: 1500 });
  }
  function qualityMenu(el) {
    const r = el.getBoundingClientRect();
    const t = Player.current;
    const items = ['flac', 'high', 'mid'].map((q) => ({
      label: Q_NAME[q],
      icon: q === 'flac' ? 'flac' : 'note',
      onClick: () => setQuality(q),
    }));
    openMenu(r.left - 120, r.top - 8 - 44 * 3 - 70, [
      { header: `<div class="t"><div>Качество звука</div><div class="s">${t ? (t.hasFlac ? 'У трека есть FLAC' : 'У трека нет FLAC — будет 320') : 'Для следующих треков'}</div></div>` },
      ...items,
    ]);
    // отметить выбранное
    $$('.ctx .mi').forEach((m, i) => {
      if (['flac', 'high', 'mid'][i] === Player.quality) m.insertAdjacentHTML('beforeend', icon('check', 'chk'));
    });
  }

  function renderModes() {
    for (const id of ['#plShuffle', '#npShuffle']) $(id).classList.toggle('on', Player.shuffle);
    for (const id of ['#plRepeat', '#npRepeat']) {
      $(id).classList.toggle('on', Player.repeat !== 'off');
      $(id).querySelector('.i').innerHTML = ICONS[Player.repeat === 'one' ? 'repeatOne' : 'repeat'];
      $(id).title = Player.repeat === 'off' ? 'Повтор выключен' : Player.repeat === 'all' ? 'Повтор очереди' : 'Повтор трека';
    }
  }

  function markPlayingRows() {
    const id = Player.current ? String(Player.current.id) : null;
    // Перебор идёт по всему документу на каждой навигации и смене трека — не трогаем строки, у которых класс уже верный
    for (const r of $$('.tr')) {
      const on = r.dataset.track === id;
      if (on !== r.classList.contains('playing')) r.classList.toggle('playing', on);
    }
    for (const r of $$('.qi')) {
      const on = +r.dataset.qi === Player.index;
      if (on !== r.classList.contains('cur')) r.classList.toggle('cur', on);
    }
  }

  // ======================================================================
  // Правая панель: очередь и текст
  // ======================================================================
  function openPanel(name) {
    if (name !== 'queue' && name !== 'lyrics') return;
    if (App.panel === name) return closePanel();
    App.panel = name;
    queueVirtual = null;
    queueLastIndex = null;
    $('#sidePanel').classList.add('open');
    $$('#spSeg button').forEach((b) => b.classList.toggle('on', b.dataset.panel === name));
    $('#plQueueBtn').classList.toggle('on', name === 'queue');
    $('#plLyricsBtn').classList.toggle('on', name === 'lyrics');
    if (name === 'queue') renderQueue();
    else {
      renderLyricsInto($('#spBody'));
      loadLyrics();
    }
  }
  function closePanel() {
    App.panel = null;
    queueVirtual = null;
    queueLastIndex = null;
    $('#sidePanel').classList.remove('open');
    $('#plQueueBtn').classList.remove('on');
    $('#plLyricsBtn').classList.remove('on');
  }
  // для мобильного модуля (жесты и системная кнопка «Назад»): mobile.js
  Object.assign(App, {
    openPanel: (n) => openPanel(n),
    closePanel: () => closePanel(),
    openNowPlaying: () => openNowPlaying(),
    closeNowPlaying: () => closeNowPlaying(),
    goBack: () => goBack(),
    hideSuggest: () => hideSuggest(),
    loadLyrics: () => loadLyrics(),
    /** Меню трека у строки списка — для долгого нажатия пальцем. */
    rowMenu(row, x, y) {
      const l = UI.Lists.get(row.dataset.list);
      trackMenu(trackFromRow(row), x, y, { playlistId: l?.source?.playlistId, queueIdx: row.dataset.queueIdx != null ? +row.dataset.queueIdx : null });
    },
  });

  const QUEUE_VIRTUAL_MIN = 36;
  const QUEUE_INITIAL_ROWS = 32;
  let queueVirtual = null;
  let queueVirtualRaf = 0;
  let queueScroller = null;
  let queueLastIndex = null;

  function queueRow(t, i) {
    return `<div class="qi${i === Player.index ? ' cur' : i < Player.index ? ' past' : ''}" role="button" tabindex="0" data-qi="${i}" data-act="queue-play" aria-current="${i === Player.index}" aria-label="${i === Player.index ? 'Текущий трек' : 'Слушать'}: ${esc(t.title)} — ${esc(artistsText(t.artists))}">
      <img loading="lazy" decoding="async" src="${esc(cover(t, 96))}" alt=""><div class="qt"><div class="q1">${esc(t.title)}</div><div class="q2">${esc(artistsText(t.artists))}</div></div>
      <span class="qd">${fmtTime(t.duration)}</span>
      ${i !== Player.index ? `<button class="icon-btn" data-act="queue-remove" title="Убрать">${icon('close')}</button>` : ''}</div>`;
  }

  function scheduleQueueVirtual() {
    if (queueVirtualRaf) return;
    queueVirtualRaf = requestAnimationFrame(() => {
      queueVirtualRaf = 0;
      renderQueueVirtual();
    });
  }

  function renderQueueVirtual() {
    const state = queueVirtual;
    if (!state || !state.root.isConnected || App.panel !== 'queue') {
      if (state && !state.root.isConnected) queueVirtual = null;
      return;
    }
    const { body, root, offset, rowH, step } = state;
    const total = Math.max(0, Player.queue.length - offset);
    if (total !== state.total) {
      state.total = total;
      state.start = state.end = -1;
      root.style.height = `${total * rowH + Math.max(0, total - 1) * (step - rowH)}px`;
    }
    if (state.rootTop == null) {
      state.rootTop = root.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
      state.viewH = body.clientHeight;
    }
    const visibleStart = body.scrollTop - state.rootTop;
    const start = Math.max(0, Math.min(total, Math.floor(visibleStart / step) - 6));
    const end = Math.max(start, Math.min(total, Math.ceil((visibleStart + state.viewH) / step) + 6));
    if (start === state.start && end === state.end) return;
    const active = document.activeElement;
    const focusedRow = root.contains(active) ? active.closest('.qi') : null;
    const focused = focusedRow ? { index: Number(focusedRow.dataset.qi) - offset, remove: active.matches('[data-act="queue-remove"]') } : null;
    state.start = start;
    state.end = end;
    const existing = new Map();
    for (const row of [...root.children]) {
      const index = Number(row.dataset.qi) - offset;
      if (index >= start && index < end) {
        row.style.top = `${index * step}px`;
        row.style.height = `${rowH}px`;
        row.setAttribute('aria-posinset', String(index + 1));
        row.setAttribute('aria-setsize', String(total));
        existing.set(index, row);
      } else row.remove();
    }
    const missing = [];
    let html = '';
    for (let index = start; index < end; index++) {
      if (existing.has(index)) continue;
      missing.push(index);
      html += queueRow(Player.queue[offset + index], offset + index);
    }
    if (html) {
      const template = document.createElement('template');
      template.innerHTML = html;
      template.content.querySelectorAll('.qi').forEach((row) => {
        const index = Number(row.dataset.qi) - offset;
        row.style.top = `${index * step}px`;
        row.style.height = `${rowH}px`;
        row.setAttribute('aria-posinset', String(index + 1));
        row.setAttribute('aria-setsize', String(total));
        existing.set(index, row);
      });
      let cursor = root.firstElementChild;
      for (const index of missing) {
        const row = existing.get(index);
        while (cursor && Number(cursor.dataset.qi) - offset < index) cursor = cursor.nextElementSibling;
        root.insertBefore(row, cursor);
        if (cursor === row) cursor = cursor.nextElementSibling;
      }
    }
    root.dataset.virtualStart = String(offset + start);
    root.dataset.virtualEnd = String(offset + end);
    if (focused && !root.contains(document.activeElement)) {
      const firstVisible = Math.max(start, Math.ceil(visibleStart / step));
      const lastVisible = Math.min(end - 1, Math.floor((visibleStart + state.viewH) / step));
      const index = Math.max(firstVisible, Math.min(lastVisible, focused.index));
      const row = root.querySelector(`.qi[data-qi="${offset + index}"]`);
      const target = focused.remove ? row?.querySelector('[data-act="queue-remove"]') || row : row;
      target?.focus({ preventScroll: true });
    }
  }

  window.addEventListener('resize', () => {
    if (!queueVirtual) return;
    queueVirtual.rootTop = null;
    scheduleQueueVirtual();
  }, { passive: true });

  function renderQueue() {
    const body = $('#spBody');
    queueVirtual = null;
    if (!Player.queue.length) {
      queueLastIndex = Player.index;
      body.innerHTML = `<div class="empty">${icon('queue')}<div>Очередь пуста</div><button class="btn primary" data-act="wave-toggle">${icon('wave')}Включить «Музыкальную орбиту»</button></div>`;
      return;
    }
    const focusedQi = body.contains(document.activeElement) ? document.activeElement.closest('.qi')?.dataset.qi : null;
    const focusedRemove = body.contains(document.activeElement) && document.activeElement.matches('[data-act="queue-remove"]');
    const focusedClear = body.contains(document.activeElement) && document.activeElement.matches('[data-act="queue-clear"]');
    const previousScroll = body.scrollTop;
    const centerCurrent = queueLastIndex !== Player.index;
    const from = Math.max(0, Player.index - 3);
    const prev = Player.queue.slice(from, Player.index);
    const cur = Player.current;
    const next = Player.queue.slice(Player.index + 1);
    const virtual = next.length >= QUEUE_VIRTUAL_MIN;
    const shown = virtual ? next.slice(0, QUEUE_INITIAL_ROWS) : next;
    body.innerHTML = `
      ${prev.length ? `<div class="sp-head">Ранее</div>${prev.map((t, k) => queueRow(t, from + k)).join('')}` : ''}
      <div class="sp-head">Сейчас играет${Player.source?.title ? ' · ' + esc(Player.source.title) : ''}</div>${cur ? queueRow(cur, Player.index) : ''}
      ${next.length ? `<div class="sp-head" style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span>Далее · ${tracksWord(next.length)}</span>${Player.endless ? '' : `<button class="more" data-act="queue-clear" style="text-transform:none;letter-spacing:0;font-weight:600">Очистить</button>`}</div><div class="q-next-list${virtual ? ' virtualized' : ''}" role="group" aria-label="Следующие треки">${shown.map((t, k) => queueRow(t, Player.index + 1 + k)).join('')}</div>` : ''}
      ${Player.endless ? `<div class="muted small" style="padding:10px 12px">${icon('sparkle')} Новые треки подбираются автоматически</div>` : ''}`;
    queueLastIndex = Player.index;
    if (centerCurrent) body.querySelector('.qi.cur')?.scrollIntoView({ block: 'center' });
    if (virtual) {
      const root = body.querySelector('.q-next-list');
      const first = root.querySelector('.qi');
      const rowH = first.getBoundingClientRect().height || 54;
      const gap = parseFloat(getComputedStyle(root).rowGap) || 0;
      root.style.height = `${next.length * rowH + Math.max(0, next.length - 1) * gap}px`;
      queueVirtual = { body, root, offset: Player.index + 1, rowH, step: rowH + gap, total: next.length, rootTop: null, viewH: body.clientHeight, start: -1, end: -1 };
      if (queueScroller !== body) {
        queueScroller?.removeEventListener('scroll', scheduleQueueVirtual);
        queueScroller = body;
        body.addEventListener('scroll', scheduleQueueVirtual, { passive: true });
      }
    }
    // Восстанавливаем глубокую прокрутку только после установки полной высоты:
    // иначе браузер обрезает её по короткой стартовой разметке и сбрасывает к началу.
    if (!centerCurrent) body.scrollTop = Math.min(previousScroll, Math.max(0, body.scrollHeight - body.clientHeight));
    if (queueVirtual) renderQueueVirtual();
    if (focusedClear) body.querySelector('.qi.cur')?.focus({ preventScroll: true });
    else if (focusedQi != null) {
      // Если удалили последнюю видимую позицию, переносим фокус на новую последнюю,
      // а не оставляем его у detached-кнопки с последующим сбросом на body.
      const fallbackQi = Math.min(Number(focusedQi), Player.queue.length - 1);
      const row = body.querySelector(`.qi[data-qi="${focusedQi}"]`) || body.querySelector(`.qi[data-qi="${fallbackQi}"]`) || body.querySelector('.qi.cur');
      const target = focusedRemove ? row?.querySelector('[data-act="queue-remove"]') || row : row;
      target?.focus({ preventScroll: true });
    }
  }

  async function loadLyrics() {
    const t = Player.current;
    if (!t) return renderLyricsAll();
    if (App.lyrics.trackId === t.id && (App.lyrics.data || App.lyrics.loading)) return;
    const offset = lyrOffset(t.id);
    App.lyrics = { trackId: t.id, data: null, loading: true, source: 'zvuk', offset };
    renderLyricsAll();
    let data = null;
    let source = 'zvuk';
    try {
      data = parseLyrics(await api('getLyrics', t.id));
    } catch {}
    if (App.lyrics.trackId !== t.id) return;
    // В Zvuk текста нет или он без времени строк — ищем синхронизированный в открытой базе LRCLIB
    if ((!data || !data.synced) && App.settings.lyrics?.external !== false) {
      // пока ищем, обычный текст из Zvuk уже виден
      App.lyrics = { trackId: t.id, data, loading: !data, searching: true, source, offset };
      lastLine = -2;
      renderLyricsAll();
      const ext = await window.zvuk.lyrics.external(t);
      if (App.lyrics.trackId !== t.id) return;
      const parsed = ext && ext.text ? parseLyrics({ text: ext.text }) : null;
      if (parsed && (parsed.synced || !data)) {
        data = parsed;
        source = 'lrclib';
      }
    }
    App.lyrics = { trackId: t.id, data: data || 'none', loading: false, source, offset };
    lastLine = -2;
    if (App.translation.on) await ensureTranslation();
    renderLyricsAll();
  }
  // Сдвиг времени текста для трека (если строки спешат или отстают): хранится на этом компьютере
  function lyrOffset(id) {
    try {
      return parseFloat(localStorage.getItem('zg.lyrOff.' + id)) || 0;
    } catch {
      return 0;
    }
  }
  function nudgeLyrics(d) {
    const L = App.lyrics;
    if (!L.trackId) return;
    L.offset = Math.round(((L.offset || 0) + d) * 100) / 100;
    if (Math.abs(L.offset) > 30) L.offset = Math.sign(L.offset) * 30;
    try {
      if (L.offset) localStorage.setItem('zg.lyrOff.' + L.trackId, String(L.offset));
      else localStorage.removeItem('zg.lyrOff.' + L.trackId);
    } catch {}
    for (const v of $$('.lyr-off b')) v.textContent = fmtOff(L.offset);
    lastLine = -2;
    syncLyrics(Player.audio.currentTime);
  }
  const fmtOff = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v || 0).toFixed(2).replace('.', ',') + ' с';
  /** Подпись источника над текстом из LRCLIB и подстройка времени строк. */
  function lyrSource(L) {
    if (L.source !== 'lrclib' || !L.data || L.data === 'none') return '';
    const sync = L.data.synced
      ? `<div class="lyr-off" title="Если строки спешат или отстают от песни"><button data-act="lyr-off" data-d="-0.25" title="Показывать строки раньше на 0,25 с">−</button><b>${fmtOff(L.offset)}</b><button data-act="lyr-off" data-d="0.25" title="Показывать строки позже на 0,25 с">+</button></div>`
      : '';
    return `<div class="lyr-src">${icon('globe')}<span>${L.data.synced ? 'Текст из LRCLIB' : 'Текст из LRCLIB · без привязки ко времени'}</span>${sync}</div>`;
  }
  function renderLyricsAll() {
    if (App.panel === 'lyrics') renderLyricsInto($('#spBody'));
    if (lyricsInNp()) renderLyricsInto($('#npLyrics'));
    const L = App.lyrics || {};
    updateTranslationButtons();
    document.dispatchEvent(new CustomEvent('zg:lyrics-state', { detail: {
      trackId: L.trackId, loading: Boolean(L.loading), searching: Boolean(L.searching), source: L.source,
      synced: Boolean(L.data && L.data !== 'none' && L.data.synced), none: L.data === 'none',
    } }));
  }
  function detectLyricsLanguage(text) {
    const cyrillic = (text.match(/[а-яё]/gi) || []).length;
    const letters = Math.max(1, (text.match(/[a-zа-яё]/gi) || []).length);
    if (cyrillic >= Math.max(3, letters * 0.12)) return { source: 'ru', target: 'en' };
    const scripts = [
      ['ja', /[\u3040-\u30ff]/], ['ko', /[\uac00-\ud7af]/], ['zh-CN', /[\u4e00-\u9fff]/],
      ['ar', /[\u0600-\u06ff]/], ['hi', /[\u0900-\u097f]/], ['th', /[\u0e00-\u0e7f]/],
    ];
    for (const [source, pattern] of scripts) if (pattern.test(text)) return { source, target: 'ru' };
    const words = text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/);
    const families = [
      ['fr', ['le','la','les','des','une','est','je','tu','il','elle','nous','vous','pour','avec','pas','sur','dans','mon','ton','ce','qui','que','au','aux','du']],
      ['es', ['el','la','los','las','de','que','y','en','un','una','por','para','con','sin','sobre','mi','tu','su','es','no']],
      ['de', ['der','die','das','und','ist','nicht','mit','für','auf','von','zu','den','dem','ein','eine','ich','du','wir','nichts','kein']],
      ['it', ['il','gli','le','di','che','non','per','con','da','del','della','nel','nella','un','una','io','tu','sei','sono','e','ma']],
      ['pt', ['o','os','as','de','que','em','um','uma','para','com','sem','sobre','eu','tu','ele','ela','não','se','da','do']],
      ['nl', ['het','de','een','van','je','ik','niet','met','voor','op','aan','dat','dit','zijn','wij','jij','en']],
      ['pl', ['że','i','nie','jest','się','do','na','po','za','z','to','jak','co','by','być','mój','twój']],
      ['tr', ['ve','veya','bir','bu','için','ile','de','da','mi','ben','sen','o','ne','ki','ama','çok','güzel','yok']],
    ];
    let best = { source: 'en', target: 'ru', score: 0 };
    for (const [source, hints] of families) {
      const score = words.filter((word) => hints.includes(word)).length;
      if (score > best.score) best = { source, target: 'ru', score };
    }
    return best;
  }

  function updateTranslationButtons() {
    const target = App.translation.target || detectLyricsLanguage(App.lyrics?.data?.synced ? App.lyrics.data.lines.map((line) => line.text).join('\n') : App.lyrics?.data?.text || '').target;
    const label = App.translation.loading ? 'Перевод…' : App.translation.on ? `Перевод: ${target.toUpperCase()}` : 'Перевод';
    for (const id of ['#npTranslateBtn', '#spTranslateBtn']) {
      const button = $(id);
      if (!button) continue;
      button.classList.toggle('on', App.translation.on);
      button.setAttribute('aria-pressed', String(App.translation.on));
      button.setAttribute('aria-busy', String(App.translation.loading));
      button.title = App.translation.on ? `${label} · выключить перевод` : 'Показать перевод текста песни';
      const text = button.querySelector('.translate-label');
      if (text) text.textContent = label;
    }
  }

  let translationSerial = 0;
  let translationRetry = 0;
  let translationRetryTimer = 0;
  function cancelTranslationRetry() {
    if (translationRetryTimer) clearTimeout(translationRetryTimer);
    translationRetryTimer = 0;
  }
  function scheduleTranslationRetry(serial, trackId, sourceKey) {
    cancelTranslationRetry();
    const attempt = ++translationRetry;
    const delay = Math.min(60000, 2000 * 2 ** Math.min(5, attempt - 1));
    App.translation.retryPending = true;
    translationRetryTimer = setTimeout(() => {
      translationRetryTimer = 0;
      App.translation.retryPending = false;
      if (serial !== translationSerial || !App.translation.on || String(Player.current?.id) !== String(trackId) || App.translation.sourceKey !== sourceKey) return;
      ensureTranslation();
    }, delay);
  }
  async function ensureTranslation() {
    const track = Player.current;
    if (!track || !App.translation.on) return;
    if (String(App.translation.trackId) !== String(track.id)) {
      cancelTranslationRetry();
      translationRetry = 0;
      App.translation.retryPending = false;
    }
    const lyrics = App.lyrics;
    if (!lyrics || !lyrics.data || lyrics.data === 'none') {
      translationSerial++;
      cancelTranslationRetry();
      App.translation.loading = false;
      App.translation.error = 'Для этого трека нет текста';
      updateTranslationButtons();
      renderLyricsAll();
      return;
    }
    const sourceLines = lyrics.data.synced ? lyrics.data.lines.map((line) => line.text) : String(lyrics.data.text || '').split(/\r?\n/);
    const sourceText = sourceLines.join('\n');
    const sourceKey = `${track.id}:${lyrics.source}:${lyrics.data.synced ? 'synced' : 'plain'}:${sourceText}`;
    if (App.translation.trackId === track.id && App.translation.sourceKey === sourceKey
      && (App.translation.data || App.translation.loading || App.translation.retryPending) && !App.translation.error) return;
    const serial = ++translationSerial;
    App.translation.trackId = track.id;
    App.translation.sourceKey = sourceKey;
    App.translation.data = null;
    App.translation.loading = true;
    App.translation.error = null;
    App.translation.retryPending = false;
    updateTranslationButtons();
    renderLyricsAll();
    try {
      const { source, target } = detectLyricsLanguage(sourceText);
      App.translation.target = target;
      updateTranslationButtons();
      const response = await window.zvuk.lyrics.translate(sourceLines, source, target);
      App.translation.cached = Boolean(response?.cached);
      if (serial !== translationSerial || String(App.translation.trackId) !== String(track.id) || !App.translation.on) return;
      const translatedLines = String(response?.lines || '').split(/\r?\n/);
      if (!translatedLines.some((line) => line.trim())) throw new Error('Пустой ответ перевода');
      if (lyrics.data.synced) {
        App.translation.data = {
          ...lyrics.data,
          lines: lyrics.data.lines.map((line, index) => ({ ...line, text: translatedLines[index] || line.text })),
        };
      } else {
        App.translation.data = { ...lyrics.data, text: translatedLines.join('\n') };
      }
      translationRetry = 0;
      App.translation.error = null;
      cancelTranslationRetry();
    } catch (error) {
      if (serial !== translationSerial) return;
      console.warn('Translation retry scheduled:', error?.message || error);
      App.translation.error = 'Перевод временно недоступен. Показываем оригинал и повторим автоматически.';
      App.translation.on = true;
      scheduleTranslationRetry(serial, track.id, sourceKey);
    } finally {
      if (serial === translationSerial) {
        App.translation.loading = false;
        updateTranslationButtons();
        renderLyricsAll();
      }
    }
  }

  async function toggleTranslation() {
    if (!Player.current) return toast('Сначала включите трек', { iconName: 'lyrics' });
    App.translation.on = !App.translation.on;
    translationSerial++;
    translationRetry = 0;
    cancelTranslationRetry();
    App.translation.retryPending = false;
    App.translation.loading = false;
    App.translation.error = null;
    window.zvuk.settings.set({ translation: App.translation.on });
    updateTranslationButtons();
    if (App.translation.on) {
      if (!App.lyrics.data || App.lyrics.data === 'none') await loadLyrics();
      await ensureTranslation();
    }
    renderLyricsAll();
  }

  function renderLyricsInto(el) {
    const L = App.lyrics;
    el.setAttribute('aria-busy', String(Boolean(Player.current && L.loading)));
    // В полноэкранном плеере подпись источника стоит над текстом, вне зоны затухания.
    const inNp = el.id === 'npLyrics';
    const translated = App.translation.on && App.translation.trackId === L.trackId ? App.translation.data : null;
    const targetLabel = App.translation.target === 'en' ? 'Английский' : 'Русский';
    const sync = translated?.synced
      ? `<div class="lyr-off" title="Если строки спешат или отстают от песни"><button data-act="lyr-off" data-d="-0.25" title="Показывать строки раньше на 0,25 с">−</button><b>${fmtOff(L.offset)}</b><button data-act="lyr-off" data-d="0.25" title="Показывать строки позже на 0,25 с">+</button></div>`
      : '';
    const src = translated ? `<div class="lyr-src">${icon('globe')}<span>${targetLabel}${L.source === 'lrclib' ? ' · LRCLIB' : ''}</span>${sync}</div>` : Player.current && L.data ? lyrSource(L) : '';
    if (inNp) $('#npLyrSrc').innerHTML = src;
    const status = !inNp && App.translation.on && !translated && L.data && L.data !== 'none' && (App.translation.loading || App.translation.error)
      ? `<div class="translation-status" role="status">${esc(App.translation.loading ? 'Переводим текст…' : App.translation.error)}</div>` : '';
    const head = inNp ? '' : `${src}${status}`;
    if (!Player.current) el.innerHTML = `<div class="empty">${icon('lyrics')}<div>Включите трек, чтобы увидеть текст</div></div>`;
    else if (L.loading || !L.data) el.innerHTML = `<div class="empty" role="status">${icon('lyrics')}<div>${L.searching ? 'В Zvuk текста нет — ищем в LRCLIB…' : 'Загружаем текст…'}</div></div>`;
    else if (L.data === 'none') el.innerHTML = `<div class="empty">${icon('lyrics')}<div>Для этого трека нет текста</div></div>`;
    else if (L.data.synced) {
      const lines = translated?.lines || L.data.lines;
      el.innerHTML = `${head}<div class="lyrics">${lines.map((l, i) => `<div class="ln" role="button" tabindex="0" data-act="lyric-seek" data-t="${l.t}" data-li="${i}" aria-label="Перейти к ${fmtTime(l.t)}: ${esc(l.text || 'музыкальная пауза')}">${esc(l.text || '♪')}</div>`).join('')}</div>`;
    } else el.innerHTML = `${head}<div class="lyrics plain">${esc(translated?.text || L.data.text)}</div>`;
    lastLine = -2;
    syncLyrics(Player.audio.currentTime);
  }
  let lastLine = -2;
  let userScrollAt = 0;
  ['#spBody', '#npLyrics'].forEach((s) => $(s).addEventListener('wheel', () => (userScrollAt = Date.now()), { passive: true }));
  function syncLyrics(cur, forceScroll = false) {
    const L = App.lyrics.data;
    if (!L || L === 'none' || !L.synced) return;
    if (App.panel !== 'lyrics' && !lyricsInNp()) return;
    cur -= App.lyrics.offset || 0; // сдвиг: строки показываются позже (+) или раньше (−)
    let idx = -1;
    let lo = 0, hi = L.lines.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (L.lines[mid].t <= cur + 0.25) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (idx === lastLine) return;
    lastLine = idx;
    for (const root of [$('#spBody'), $('#npLyrics')]) {
      const lines = root.querySelectorAll('.lyrics .ln');
      if (!lines.length) continue;
      lines.forEach((el, i) => {
        el.classList.toggle('cur', i === idx);
        el.classList.toggle('past', i < idx);
      });
      if (idx >= 0 && (forceScroll || Date.now() - userScrollAt > 3500)) {
        const el = lines[idx];
        const box = root;
        const target = el.offsetTop - box.clientHeight * 0.38;
        box.scrollTo({ top: target, behavior: forceScroll ? 'auto' : 'smooth' });
      }
    }
  }
  let lyricsResizeRaf = 0;
  window.addEventListener('resize', () => {
    if (!lyricsInNp() || lyricsResizeRaf) return;
    lyricsResizeRaf = requestAnimationFrame(() => {
      lyricsResizeRaf = 0;
      // Масштаб меняет высоту панели: активная строка должна остаться в рабочей области.
      lastLine = -2;
      syncLyrics(Player.audio.currentTime, true);
    });
  }, { passive: true });

  // ======================================================================
  // Полноэкранный плеер
  // ======================================================================
  function npOpen() {
    return NP.isOpen;
  }
  function lyricsInNp() {
    return NP.isOpen && NP.lyricsOn;
  }
  function openNowPlaying() {
    if (!Player.current) return toast('Сначала включите трек');
    NP.open();
    if (NP.lyricsOn) {
      renderLyricsInto($('#npLyrics'));
      loadLyrics();
    }
    const a = Player.audio;
    const d = a.duration || Player.current?.duration || 0;
    npSeekUI.setForce(d ? a.currentTime / d : 0);
    $('#npCur').textContent = fmtTime(a.currentTime);
    $('#npDur').textContent = fmtTime(d);
  }
  function closeNowPlaying() {
    NP.close();
  }
  function toggleNpLyrics() {
    if (NP.toggleLyrics()) {
      renderLyricsInto($('#npLyrics'));
      loadLyrics();
    }
  }

  // ======================================================================
  // Меню трека
  // ======================================================================
  function trackFromRow(row) {
    if (row.dataset.queueIdx != null) return Player.queue[+row.dataset.queueIdx];
    const l = UI.Lists.get(row.dataset.list);
    return l ? l.tracks[+row.dataset.idx] : null;
  }

  /** Подпись плейлиста в меню: у однофамильцев добавляем число треков, иначе их не различить. */
  function playlistLabel(p, list) {
    const title = p.title || '';
    const same = list.filter((x) => (x.title || '').trim().toLowerCase() === title.trim().toLowerCase());
    return same.length > 1 && p.trackCount != null ? `${title} · ${p.trackCount}` : title;
  }

  function trackMenu(t, x, y, ctx = {}) {
    if (!t) return;
    const liked = App.likes.track.has(String(t.id));
    const own = App.playlists.filter((p) => App.isOwnPlaylist(p));
    const items = [
      { header: `<img src="${esc(cover(t, 96))}" alt=""><div class="t"><div>${esc(t.title)}</div><div class="s">${esc(artistsText(t.artists))}</div></div>` },
      { label: 'Играть следующим', icon: 'playNext', onClick: () => (Player.playNext(t), toast('Будет играть следующим', { iconName: 'playNext', ms: 1500 })) },
      { label: 'Добавить в очередь', icon: 'addQueue', onClick: () => (Player.addToQueue(t), toast('Добавлено в очередь', { iconName: 'addQueue', ms: 1500 })) },
      {
        label: 'Добавить в плейлист',
        icon: 'addList',
        sub: () => [
          { label: 'Новый плейлист', icon: 'plus', onClick: () => createPlaylist([t.id]) },
          ...(own.length ? [{ sep: true }] : []),
          ...own.map((p) => ({ label: playlistLabel(p, own), icon: 'playlist', onClick: () => addToPlaylist(p, [t]) })),
        ],
      },
      { sep: true },
      { label: liked ? 'Убрать из любимых' : 'Нравится', icon: liked ? 'heartFill' : 'heart', onClick: () => App.toggleLike('track', t.id) },
      { label: 'Радио по треку', icon: 'radio', onClick: () => startRadio('TRACK', t.id, t.title) },
      ...(t.artists || []).slice(0, 3).map((a) => ({ label: `К исполнителю: ${a.title}`, icon: 'mic', onClick: () => navigate('artist', { id: a.id }) })),
      ...(t.release ? [{ label: 'Перейти к альбому', icon: 'album', onClick: () => navigate('release', { id: t.release.id }) }] : []),
      { label: 'Скопировать ссылку', icon: 'link', onClick: () => copyLink(`https://zvuk.com/track/${t.id}`) },
    ];
    if (ctx.playlistId) items.push({ sep: true }, { label: 'Удалить из плейлиста', icon: 'trash', danger: true, onClick: () => removeFromPlaylist(ctx.playlistId, t) });
    if (ctx.queueIdx != null && ctx.queueIdx !== Player.index) items.push({ sep: true }, { label: 'Убрать из очереди', icon: 'close', onClick: () => Player.removeAt(ctx.queueIdx) });
    openMenu(x, y, items);
  }

  // ======================================================================
  // Делегирование кликов
  // ======================================================================
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    const d = el.dataset;
    switch (act) {
      case 'nav':
        e.stopPropagation();
        if (el.classList.contains('nav-item')) navTapEffect(el, e);
        if (d.view === 'search') showRecentTop();
        else hideRecentTop();
        if (d.view === 'search' && App.route?.view !== 'search') navigate('search', { q: $('#searchInput').value.trim() });
        else if (d.view !== 'search') navigate(d.view, d.id ? { id: d.id } : {});
        else $('#searchInput').focus();
        closeNowPlayingIfNav(el);
        break;
      case 'open':
        if (e.target.closest('[data-act="play-entity"]')) return;
        if (d.kind === 'wave') return startEditorialWave(d.id);
        if (d.kind === 'new-playlist') return createPlaylist();
        navigate(d.kind, { id: d.id });
        break;
      case 'play-entity':
        e.stopPropagation();
        playEntity(d.kind, d.id);
        break;
      case 'play-row': {
        e.stopPropagation();
        const row = el.closest('[data-list]') || el;
        if (row.dataset.queueIdx != null) { Player.playAt(+row.dataset.queueIdx); syncTrackPlayIcons(true); return; }
        const l = UI.Lists.get(row.dataset.list);
        if (l) { Player.playList(l.tracks, +row.dataset.idx, l.source || { kind: 'list', title: '' }); syncTrackPlayIcons(true); }
        break;
      }
      case 'play-list-all':
      case 'shuffle-list': {
        const l = UI.Lists.get(d.list);
        if (!l || !l.tracks.length) return;
        if (act === 'shuffle-list' && !Player.shuffle) Player.toggleShuffle();
        if (act === 'play-list-all' && Player.shuffle) Player.toggleShuffle();
        Player.playList(l.tracks, act === 'shuffle-list' ? Math.floor(Math.random() * l.tracks.length) : 0, l.source);
        break;
      }
      case 'like':
        e.stopPropagation();
        App.toggleLike(d.type, d.id);
        break;
      case 'like-current':
        if (Player.current) App.toggleLike('track', Player.current.id);
        break;
      case 'track-menu': {
        e.stopPropagation();
        const row = el.closest('.tr');
        const r = el.getBoundingClientRect();
        const l = UI.Lists.get(row.dataset.list);
        trackMenu(trackFromRow(row), r.left - 200, r.bottom + 4, { playlistId: l?.source?.playlistId, queueIdx: row.dataset.queueIdx != null ? +row.dataset.queueIdx : null });
        break;
      }
      case 'current-menu': {
        const r = el.getBoundingClientRect();
        // (ниже — меню текущего трека)
        trackMenu(Player.current, r.left, r.top - 380);
        break;
      }
      case 'entity-menu': {
        const r = el.getBoundingClientRect();
        if (d.kind === 'playlist') {
          const p = App.playlists.find((x) => String(x.id) === String(d.id)) || (await api('getPlaylist', d.id));
          openMenu(r.left, r.bottom + 6, await playlistMenuActions(p));
        } else if (d.kind === 'release') {
          const rel = await api('getRelease', d.id);
          const own = App.playlists.filter((p) => App.isOwnPlaylist(p));
          openMenu(r.left, r.bottom + 6, [
            { label: 'Добавить в очередь', icon: 'addQueue', onClick: () => Player.addToQueue(rel.tracks.map((t) => ({ ...t, release: t.release || { id: rel.id, title: rel.title, image: rel.image } }))) },
            { label: 'Добавить в плейлист', icon: 'addList', sub: () => [{ label: 'Новый плейлист', icon: 'plus', onClick: () => createPlaylist(rel.tracks.map((t) => t.id)) }, ...(own.length ? [{ sep: true }] : []), ...own.map((p) => ({ label: playlistLabel(p, own), icon: 'playlist', onClick: () => addToPlaylist(p, rel.tracks) }))] },
            { label: 'Скопировать ссылку', icon: 'link', onClick: () => copyLink(`https://zvuk.com/release/${rel.id}`) },
          ]);
        }
        break;
      }
      case 'toggle':
        Player.toggle();
        break;
      case 'next':
        Player.next();
        break;
      case 'prev':
        Player.prev();
        break;
      case 'shuffle':
        Player.toggleShuffle();
        break;
      case 'repeat':
        Player.cycleRepeat();
        break;
      case 'mute':
        Player.toggleMute();
        break;
      case 'panel':
        openPanel(d.panel);
        break;
      case 'panel-close':
        closePanel();
        break;
      case 'queue-play':
        if (e.target.closest('[data-act="queue-remove"]')) return;
        Player.playAt(+el.dataset.qi);
        break;
      case 'queue-remove':
        e.stopPropagation();
        Player.removeAt(+el.closest('.qi').dataset.qi);
        break;
      case 'queue-clear':
        Player.clearUpcoming();
        break;
      case 'lyric-seek':
        Player.seek(+d.t + (App.lyrics.offset || 0));
        userScrollAt = 0;
        break;
      case 'lyr-off':
        nudgeLyrics(+d.d);
        break;
      case 'lyrics-ext': {
        const on = !(App.settings.lyrics?.external !== false);
        App.settings.lyrics = { ...(App.settings.lyrics || {}), external: on };
        window.zvuk.settings.set({ lyrics: App.settings.lyrics });
        el.classList.toggle('on', on);
        el.setAttribute('aria-checked', String(on));
        // текущий трек перечитаем с новым режимом
        App.lyrics = { trackId: null, data: null, loading: false };
        translationSerial++;
        App.translation.trackId = null;
        App.translation.sourceKey = null;
        App.translation.data = null;
        App.translation.loading = false;
        App.translation.error = null;
        if (App.panel === 'lyrics' || lyricsInNp()) loadLyrics();
        break;
      }
      case 'nowplaying':
        openNowPlaying();
        break;
      case 'nowplaying-close':
        closeNowPlaying();
        break;
      case 'translation-toggle':
        await toggleTranslation();
        break;
      case 'np-lyrics':
        toggleNpLyrics();
        break;
      case 'np-viz':
        NP.toggleViz();
        break;
      case 'np-eq':
        NP.toggleEq();
        break;
      case 'toggle-compact':
        toggleCompact();
        break;
      case 'quality-menu':
        e.stopPropagation();
        qualityMenu(el);
        break;
      case 'wave-toggle':
        if (Player.source?.kind === 'wave' && Player.current) Player.toggle();
        else startMyWave();
        break;
      case 'wave-focus':
        setWaveFocus(!document.body.classList.contains('wave-focus'));
        break;
      case 'wave-set': {
        const w = { ...(App.settings.wave || {}) };
        w[d.key] = d.val;
        await saveWave(w, true);
        break;
      }
      case 'wave-genre': {
        const w = { ...(App.settings.wave || {}) };
        let g = new Set(w.genres || []);
        if (d.val === '__clear') g = new Set();
        else g.has(d.val) ? g.delete(d.val) : g.add(d.val);
        w.genres = [...g];
        await saveWave(w, false);
        break;
      }
      case 'radio':
        startRadio(d.type, d.id, d.title);
        break;
      case 'create-playlist':
        createPlaylist();
        break;
      case 'sec-toggle':
        e.stopPropagation();
        toggleSection(d.sec);
        break;
      case 'search':
        input.value = d.q;
        doSearch(d.q);
        break;
      case 'clear-searches':
        localStorage.removeItem('zg.searches');
        hideRecentTop();
        render(true);
        break;
      case 'expand-tracks': {
        const box = $('#searchTracks');
        if (box) box.style.maxHeight = 'none';
        el.remove();
        break;
      }
      case 'expand-pop':
        Views.popMore(el);
        break;
      case 'collapse-pop':
        Views.popMore(el, true);
        break;
      case 'top-toggle':
        Views.topToggle(el);
        break;
      case 'shelf-scroll': {
        const sh = el.closest('.section').querySelector('.shelf');
        sh.scrollBy({ left: +d.dir * sh.clientWidth * 0.85 });
        break;
      }
      case 'reload-view':
        announce('Повторяем загрузку страницы');
        api.invalidate('');
        render(true);
        break;
      case 'back':
        goBack();
        break;
      case 'forward':
        goForward();
        break;
      case 'quality':
        setQuality(d.q);
        break;
      case 'performance-mode': {
        setPerformanceMode(d.mode);
        $$('[data-act="performance-mode"]').forEach((button) => {
          const on = button.dataset.mode === App.settings.performanceMode;
          button.classList.toggle('on', on);
          button.setAttribute('aria-pressed', String(on));
        });
        const note = $('#perfModeNote');
        if (note) note.textContent = {
          auto: 'Полное качество, разрешение и частота дисплея. Приложение само прекращает невидимую и ненужную работу без ограничения FPS.',
          full: 'Все видимые эффекты и анимации активны. Полное разрешение, материалы и максимальная частота дисплея.',
          eco: 'Только декоративный фон становится статичным. Разрешение, материалы и частота кадров не снижаются.',
        }[App.settings.performanceMode];
        break;
      }
      case 'toggle-liquid':
        App.settings.liquidGlass = !App.settings.liquidGlass;
        document.body.classList.toggle('liquid-on', App.settings.liquidGlass);
        el.classList.toggle('on', App.settings.liquidGlass);
        el.setAttribute('aria-checked', String(App.settings.liquidGlass));
        window.zvuk.settings.set({ liquidGlass: App.settings.liquidGlass });
        break;
      case 'logout': {
        const ok = await modal({ title: 'Выйти из аккаунта?', text: 'Токен будет удалён с этого компьютера.', okText: 'Выйти', danger: true });
        if (!ok) return;
        Player.pause();
        // Чистим интерфейс в любом случае: сбой команды не должен оставлять полу-состояние.
        const r = await window.zvuk.auth.logout();
        if (r && !r.ok) toast('Не удалось удалить токен с компьютера — перезапустите приложение', { error: true });
        App.likes = { track: new Set(), release: new Set(), artist: new Set(), playlist: new Set() };
        App.playlists = [];
        localStorage.removeItem('zg.queue.v1');
        showLogin();
        break;
      }
      case 'open-telegram':
        window.zvuk.openZvuk('https://t.me/sberzvukpc');
        break;
      case 'open-zvuk':
        window.zvuk.openZvuk(d.url);
        break;
      case 'login-refresh':
        window.zvuk.auth.reloadEmbedded();
        break;
      case 'login-external':
        window.zvuk.openZvuk('https://zvuk.com/');
        break;
      case 'login-manual':
        showManualLogin();
        break;
      case 'login-embedded':
        openEmbeddedLogin();
        break;
      case 'paste-token':
        loginWithText(await window.zvuk.readClipboard());
        break;
    }
  });

  /** Нажатие на пункт меню: «пружинящая» иконка и волна света от точки клика. */
  function navTapEffect(el, e) {
    el.classList.remove('tap');
    void el.offsetWidth;
    el.classList.add('tap');
    setTimeout(() => el.classList.remove('tap'), 520);
    const r = el.getBoundingClientRect();
    const rip = document.createElement('span');
    rip.className = 'rip';
    rip.style.left = (e.clientX || r.left + r.width / 2) - r.left + 'px';
    rip.style.top = (e.clientY || r.top + r.height / 2) - r.top + 'px';
    el.appendChild(rip);
    setTimeout(() => rip.remove(), 700);
  }

  function closeNowPlayingIfNav(el) {
    if (npOpen() && el.closest('#nowPlaying')) closeNowPlaying();
  }

  async function saveWave(w, restart) {
    App.settings.wave = w;
    window.zvuk.settings.set({ wave: w });
    // Обновляем отмеченные варианты без перерисовки страницы
    $$('[data-act="wave-set"]').forEach((b) => b.classList.toggle('on', (w[b.dataset.key] || 'any') === b.dataset.val));
    $$('[data-act="wave-genre"]').forEach((b) => b.dataset.val !== '__clear' && b.classList.toggle('on', (w.genres || []).includes(b.dataset.val)));
    const clr = $('#genreClear');
    if (clr) clr.classList.toggle('hidden', !(w.genres || []).length);
    const sum = $('#waveSummary');
    if (sum && !sum.closest('.zero-gravity')) sum.textContent = UI.waveSummary(w);
    Views._waveTune?.(w);
    if (restart || Player.source?.kind === 'wave') {
      clearTimeout(saveWave.t);
      saveWave.t = setTimeout(startMyWave, restart ? 0 : 700);
    }
  }

  // Двойной клик по строке — воспроизвести; одиночный — выделить
  document.addEventListener('dblclick', (e) => {
    const row = e.target.closest('.tr');
    if (!row || e.target.closest('button, .lnk')) return;
    if (row.dataset.queueIdx != null) return Player.playAt(+row.dataset.queueIdx);
    const l = UI.Lists.get(row.dataset.list);
    if (l) Player.playList(l.tracks, +row.dataset.idx, l.source || { kind: 'list', title: '' });
  });
  document.addEventListener('mousedown', (e) => {
    const row = e.target.closest('.tr');
    $$('.tr.sel').forEach((r) => r !== row && r.classList.remove('sel'));
    if (row) row.classList.add('sel');
  });
  document.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.tr');
    const qi = e.target.closest('.qi');
    if (row) {
      e.preventDefault();
      const l = UI.Lists.get(row.dataset.list);
      trackMenu(trackFromRow(row), e.clientX, e.clientY, { playlistId: l?.source?.playlistId, queueIdx: row.dataset.queueIdx != null ? +row.dataset.queueIdx : null });
    } else if (qi) {
      e.preventDefault();
      trackMenu(Player.queue[+qi.dataset.qi], e.clientX, e.clientY, { queueIdx: +qi.dataset.qi });
    } else if (e.target.closest('.card[data-kind="playlist"], .sp-item')) {
      e.preventDefault();
      const id = e.target.closest('[data-id]').dataset.id;
      const p = App.playlists.find((x) => String(x.id) === String(id));
      if (p) playlistMenuActions(p).then((items) => openMenu(e.clientX, e.clientY, items));
    } else if (!e.target.closest('input')) e.preventDefault();
  });
  // Кнопки «назад/вперёд» на мыши
  document.addEventListener('mouseup', (e) => {
    if (e.button === 3) goBack();
    if (e.button === 4) goForward();
  });

  // ======================================================================
  // Поиск с подсказками
  // ======================================================================
  const input = $('#searchInput');
  const sugg = $('#suggest');
  let suggItems = [];
  let suggIdx = -1;
  let suggSeq = 0;
  const recentTop = $('#recentTop');
  const recentTopList = $('#recentTopList');

  App.recentSearches = () => {
    try {
      const list = JSON.parse(localStorage.getItem('zg.searches') || '[]');
      return Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x.trim()).slice(0, 12) : [];
    } catch {
      return [];
    }
  };
  function fillRecentTop() {
    const list = App.recentSearches().slice(0, 6);
    recentTopList.innerHTML = list
      .map((q) => `<button class="recent-query" data-act="search" data-q="${esc(q)}" title="${esc(q)}">${icon('clock')}<span>${esc(q)}</span></button>`)
      .join('');
    hydrateIcons(recentTopList);
    return list.length;
  }
  function fitRecentTop() {
    if (recentTop.classList.contains('hidden')) return;
    const items = $$('.recent-query', recentTopList);
    items.forEach((b) => {
      b.classList.remove('hidden');
      b.style.maxWidth = '';
    });
    // Показываем целые кнопки: обрезанный наполовину запрос выглядит как ошибка вёрстки.
    for (let i = items.length - 1; i > 0 && recentTopList.scrollWidth > recentTopList.clientWidth + 1; i--) items[i].classList.add('hidden');
    if (items[0] && recentTopList.scrollWidth > recentTopList.clientWidth + 1) items[0].style.maxWidth = Math.max(48, recentTopList.clientWidth) + 'px';
    recentTop.classList.toggle('has-more', items.some((b) => b.classList.contains('hidden')));
  }
  let recentFitFrame = 0;
  function queueRecentFit() {
    if (recentFitFrame || recentTop.classList.contains('hidden')) return;
    recentFitFrame = requestAnimationFrame(() => {
      recentFitFrame = 0;
      fitRecentTop();
    });
  }
  function showRecentTop() {
    if (!fillRecentTop()) return hideRecentTop();
    recentTop.classList.remove('hidden');
    fitRecentTop();
    queueRecentFit();
  }
  function hideRecentTop() {
    recentTop.classList.add('hidden');
    recentTop.classList.remove('has-more');
  }
  // Плавное изменение ширины поиска меняет место для запросов на каждом кадре.
  // Observer живёт постоянно, но пересчёт шести кнопок происходит только при реальном resize видимой ленты.
  const recentSizeObserver = new ResizeObserver(queueRecentFit);
  recentSizeObserver.observe(recentTopList);
  window.addEventListener('resize', queueRecentFit);
  recentTop.addEventListener('mousedown', (e) => {
    // Не отдаём фокус до клика по запросу — иначе лента успевает скрыться.
    if (e.target.closest('.recent-query')) e.preventDefault();
  });
  recentTop.addEventListener('focusout', () =>
    setTimeout(() => {
      if (document.activeElement !== input && !recentTop.contains(document.activeElement)) hideRecentTop();
    }, 150),
  );
  recentTop.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const items = $$('.recent-query:not(.hidden)', recentTopList);
    const at = items.indexOf(document.activeElement);
    if (!items.length) return;
    e.preventDefault();
    items[(at + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length].focus();
  });

  function rememberSearch(q) {
    if (!q) return;
    const list = App.recentSearches().filter((x) => x.toLowerCase() !== q.toLowerCase());
    list.unshift(q);
    localStorage.setItem('zg.searches', JSON.stringify(list.slice(0, 12)));
    if (!recentTop.classList.contains('hidden')) {
      fillRecentTop();
      fitRecentTop();
    }
  }
  function doSearch(q) {
    q = q.trim();
    hideSuggest();
    if (!q) {
      navigate('search', {});
      showRecentTop();
      return;
    }
    hideRecentTop();
    rememberSearch(q);
    if (App.route?.view === 'search') {
      App.route.params = { q };
      render();
    } else navigate('search', { q });
  }

  const liveSearch = debounce(() => {
    const q = input.value.trim();
    if (App.route?.view === 'search' && q !== (App.route.params.q || '')) {
      App.route.params = { q };
      render(true);
    }
  }, 450);

  // Подсказки живут на уровне окна (иначе их перекрывает основная панель) — ставим под строкой поиска
  function placeSuggest() {
    const r = $('#searchPill').getBoundingClientRect();
    sugg.style.left = r.left + 'px';
    sugg.style.top = r.bottom + 8 + 'px';
    sugg.style.width = Math.max(r.width, 380) + 'px';
  }
  window.addEventListener('resize', () => !sugg.classList.contains('hidden') && placeSuggest());

  const loadSuggest = debounce(async () => {
    const q = input.value.trim();
    const seq = ++suggSeq;
    if (q.length < 2 || document.activeElement !== input) return hideSuggest();
    const [ac, qs] = await Promise.allSettled([api('autocomplete', q), api('quickSearch', q, 7)]);
    if (seq !== suggSeq || document.activeElement !== input) return;
    const queries = (ac.value || []).filter((x) => x.toLowerCase() !== q.toLowerCase()).slice(0, 3);
    const ents = qs.value || [];
    suggItems = [...queries.map((x) => ({ type: 'q', q: x })), ...ents.map((x) => ({ type: 'e', x }))];
    suggIdx = -1;
    if (!suggItems.length) return hideSuggest();
    const typeName = { Track: 'Трек', Artist: 'Исполнитель', Release: 'Альбом', Playlist: 'Плейлист' };
    sugg.innerHTML = suggItems
      .map((it, i) => {
        if (it.type === 'q') return `<div class="sg-q" data-si="${i}">${icon('search')}<span>${esc(it.q)}</span></div>`;
        const x = it.x;
        const sub = x.__typename === 'Track' ? artistsText(x.artists) : x.__typename === 'Release' ? artistsText(x.artists) : '';
        return `<div class="sg-item" data-si="${i}"><img class="${x.__typename === 'Artist' ? 'round' : ''}" src="${esc(cover(x, 96))}" alt="">
          <div class="sg-text"><div>${esc(x.title)}</div>${sub ? `<div class="muted small">${esc(sub)}</div>` : ''}</div><span class="sg-type">${typeName[x.__typename]}</span></div>`;
      })
      .join('');
    hydrateIcons(sugg);
    placeSuggest();
    sugg.classList.remove('hidden');
  }, 180);

  function hideSuggest() {
    sugg.classList.add('hidden');
    suggItems = [];
    suggIdx = -1;
  }
  function pickSuggest(i) {
    const it = suggItems[i];
    if (!it) return;
    hideSuggest();
    if (it.type === 'q') {
      input.value = it.q;
      return doSearch(it.q);
    }
    const x = it.x;
    rememberSearch(input.value.trim());
    input.blur();
    if (x.__typename === 'Track') Player.playList([x], 0, { kind: 'list', title: x.title });
    else navigate(x.__typename === 'Artist' ? 'artist' : x.__typename === 'Release' ? 'release' : 'playlist', { id: x.id });
  }

  input.addEventListener('input', () => {
    if (input.value.trim()) hideRecentTop();
    else if (document.activeElement === input) showRecentTop();
    if (App.route?.view === 'search') {
      hideSuggest();
      liveSearch();
    } else loadSuggest();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!suggItems.length) {
        if (e.key === 'ArrowDown' && !recentTop.classList.contains('hidden')) {
          e.preventDefault();
          $('.recent-query:not(.hidden)', recentTopList)?.focus();
        }
        return;
      }
      e.preventDefault();
      suggIdx = (suggIdx + (e.key === 'ArrowDown' ? 1 : -1) + suggItems.length) % suggItems.length;
      $$('[data-si]', sugg).forEach((el) => el.classList.toggle('active', +el.dataset.si === suggIdx));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (suggIdx >= 0) pickSuggest(suggIdx);
      else doSearch(input.value);
    } else if (e.key === 'Escape') {
      hideSuggest();
      input.blur();
    }
  });
  input.addEventListener('focus', showRecentTop);
  input.addEventListener('blur', () =>
    setTimeout(() => {
      hideSuggest();
      if (!recentTop.contains(document.activeElement)) hideRecentTop();
    }, 150),
  );
  sugg.addEventListener('mousedown', (e) => {
    const el = e.target.closest('[data-si]');
    if (el) {
      e.preventDefault();
      pickSuggest(+el.dataset.si);
    }
  });

  // ======================================================================
  // Горячие клавиши
  // ======================================================================
  // Ненативные кнопки и ссылки повторяют поведение Enter / Space без двойного срабатывания плеера.
  document.addEventListener('keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ' && e.code !== 'Space') || e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
    if (e.target.closest('button, a, input, textarea, select, [contenteditable], [role="slider"]')) return;
    const el = e.target.closest('[data-act][role="button"], [data-act][role="link"], .cf-item[role="button"]');
    if (!el) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    el.click();
  });
  document.addEventListener('keydown', (e) => {
    const typing = e.target.closest('input, textarea, [contenteditable]');
    if ((e.ctrlKey && (e.key === 'k' || e.key === 'f' || e.code === 'KeyK' || e.code === 'KeyF')) || (e.key === '/' && !typing)) {
      e.preventDefault();
      input.focus();
      input.select();
      showRecentTop();
      return;
    }
    if (e.key === 'Escape') {
      closeMenu();
      if (NP.eqOpen) NP.closeEq();
      else if (npOpen()) closeNowPlaying();
      else if (document.body.classList.contains('wave-focus')) setWaveFocus(false);
      return;
    }
    if (e.altKey && e.key === 'ArrowLeft') return goBack();
    if (e.altKey && e.key === 'ArrowRight') return goForward();
    if (typing || $('#modalLayer').children.length) return;
    if (e.code === 'Space') {
      if (e.target.closest('button, a, [role="button"], [role="link"], [role="slider"], select')) return;
      e.preventDefault();
      Player.toggle();
    } else if (e.ctrlKey && e.key === 'ArrowRight') Player.next();
    else if (e.ctrlKey && e.key === 'ArrowLeft') Player.prev();
    else if (e.shiftKey && e.key === 'ArrowRight') Player.seekRel(10);
    else if (e.shiftKey && e.key === 'ArrowLeft') Player.seekRel(-10);
    else if (e.ctrlKey && e.key === 'ArrowUp') {
      e.preventDefault();
      Player.setVolume(Player.volume + 0.05);
    } else if (e.ctrlKey && e.key === 'ArrowDown') {
      e.preventDefault();
      Player.setVolume(Player.volume - 0.05);
    } else if (e.ctrlKey && (e.key === 'l' || e.code === 'KeyL')) {
      e.preventDefault();
      if (Player.current) App.toggleLike('track', Player.current.id);
    } else if (!e.ctrlKey && (e.key === 'm' || e.code === 'KeyM')) Player.toggleMute();
    else if (!e.ctrlKey && e.code === 'KeyF' && App.route?.view === 'visualizer') {
      const st = $('#vizStage');
      if (st) document.fullscreenElement ? document.exitFullscreen() : st.requestFullscreen().catch(() => {});
    }
  });

  // ======================================================================
  // Иконки для панели задач и окна (рисуются на canvas)
  // ======================================================================
  function sendIcons() {
    const draw = (fn, size = 32) => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d');
      g.fillStyle = '#ffffff';
      fn(g, size);
      return c.toDataURL('image/png');
    };
    const tri = (g, x, y, w, h, dir) => {
      g.beginPath();
      if (dir > 0) {
        g.moveTo(x, y);
        g.lineTo(x + w, y + h / 2);
        g.lineTo(x, y + h);
      } else {
        g.moveTo(x + w, y);
        g.lineTo(x, y + h / 2);
        g.lineTo(x + w, y + h);
      }
      g.closePath();
      g.fill();
    };
    const icons = {
      play: draw((g) => tri(g, 10, 7, 15, 18, 1)),
      pause: draw((g) => {
        g.fillRect(8, 7, 6, 18);
        g.fillRect(18, 7, 6, 18);
      }),
      next: draw((g) => {
        tri(g, 6, 8, 14, 16, 1);
        g.fillRect(21, 8, 4, 16);
      }),
      prev: draw((g) => {
        tri(g, 12, 8, 14, 16, -1);
        g.fillRect(7, 8, 4, 16);
      }),
    };
    window.zvuk.player.thumbarIcons(icons);
    // Тот же фирменный знак, что и в оболочке: один локальный SVG без сетевых ресурсов.
    const brand = new Image();
    brand.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 256;
      c.getContext('2d').drawImage(brand, 0, 0, 256, 256);
      window.zvuk.player.appIcon(c.toDataURL('image/png'));
    };
    brand.src = 'brand.png';
  }

  // ======================================================================
  // Служебный режим снимка экрана
  // ======================================================================
    async function screenshotWhenReady() {
    // Стенд проверок живёт в отдельном модуле: в обычной работе он не читается и не парсится
    const { run } = await import('./selftest.js');
    return run({
      params,
      closePanel, ensureTranslation, followIndicator, loadLyrics, navigate, openNowPlaying, openPanel,
      recentTop, recentTopList, renderLyricsAll, renderQueue, setWaveFocus, showRecentTop, startMyWave,
      toggleCompact, toggleSection, trackFromRow, trackMenu,
    });
  }

  boot().catch((e) => {
    console.error(e);
    document.body.insertAdjacentHTML('beforeend', `<div style="position:fixed;inset:0;display:grid;place-items:center;color:#fff">Ошибка запуска: ${esc(e.message)}</div>`);
  });
})();
