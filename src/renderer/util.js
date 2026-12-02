'use strict';
/* Общие утилиты интерфейса */
(function () {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /** URL картинки Zvuk нужного размера. */
  function img(src, size = 300) {
    if (!src) return '';
    let s = typeof src === 'object' ? src.src : src;
    if (!s) return '';
    if (s.startsWith('/')) s = 'https://zvuk.com' + s;
    // Сервер картинок принимает только subtype=cover|cover_background
    s = s.replace('subtype=secondImage', 'subtype=cover');
    if (s.includes('{size}')) return s.replace('{size}', `${size}x${size}`);
    return s;
  }
  /** Обложка сущности (трек, релиз, плейлист, исполнитель). */
  function cover(item, size = 300) {
    if (!item) return '';
    if (item.coverV1?.src) return img(item.coverV1.src, size);
    if (item.release?.image?.src) return img(item.release.image.src, size);
    if (item.image?.src) return img(item.image.src, size);
    return '';
  }
  /** Обложка плейлиста: своя, мозаика 2×2 из альбомов треков или одна обложка трека. */
  function playlistArt(p, size = 300) {
    if (!p) return '';
    if (p.coverV1?.src) return `<img loading="lazy" decoding="async" src="${esc(img(p.coverV1.src, size))}" alt="">`;
    const m = p.mosaic || [];
    if (m.length >= 4)
      return `<div class="mosaic">${m.slice(0, 4).map((s) => `<img loading="lazy" decoding="async" src="${esc(img(s, Math.round(size / 2)))}" alt="">`).join('')}</div>`;
    if (m.length) return `<img loading="lazy" decoding="async" src="${esc(img(m[0], size))}" alt="">`;
    if (p.image?.src && !p.image.src.startsWith('/')) return `<img loading="lazy" decoding="async" src="${esc(img(p.image.src, size))}" alt="">`;
    return '';
  }

  function palette(item) {
    const p = item?.release?.image?.palette || item?.image?.palette;
    if (!p) return null;
    return p.split(',').map((x) => x.trim()).filter((x) => /^#[0-9a-f]{6}$/i.test(x));
  }

  const pad = (n) => String(n).padStart(2, '0');
  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    sec = Math.floor(sec);
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }
  function fmtTotal(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return h ? `${h} ч ${m} мин` : `${m} мин`;
  }
  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }
  const tracksWord = (n) => `${n} ${plural(n, 'трек', 'трека', 'треков')}`;
  const year = (d) => (d ? String(d).slice(0, 4) : '');
  const RELEASE_TYPES = { album: 'Альбом', single: 'Сингл', ep: 'EP', compilation: 'Сборник' };
  const releaseType = (t) => RELEASE_TYPES[t] || 'Альбом';
  const artistsText = (arr) => (arr || []).map((a) => a.title).join(', ');
  const artistsLinks = (arr) =>
    (arr || []).map((a) => `<span class="lnk" role="link" tabindex="0" data-act="nav" data-view="artist" data-id="${esc(a.id)}" aria-label="Открыть исполнителя: ${esc(a.title)}">${esc(a.title)}</span>`).join(', ');

  function debounce(fn, ms) {
    let t;
    return (...a) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...a), ms);
    };
  }
  function shuffleArr(a) {
    const r = a.slice();
    for (let i = r.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [r[i], r[j]] = [r[j], r[i]];
    }
    return r;
  }

  // ---------- Цвета ----------
  function hexToHsl(hex) {
    const n = parseInt(hex.slice(1), 16);
    let r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }
  const hsl = (h, s, l) => `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;

  /** Из палитры обложки делает цвета темы: акценты и пятна фона. */
  function themeFromPalette(colors) {
    if (!colors || !colors.length) return null;
    const hs = colors.map(hexToHsl);
    // Самый «живой» цвет — тот, у кого насыщенность выше и светлота не крайняя.
    const score = ([, s, l]) => s * (1 - Math.abs(l - 0.5) * 1.4);
    const sorted = hs.slice().sort((a, b) => score(b) - score(a));
    const main = sorted[0];
    // Почти бесцветная обложка — оставляем фирменные цвета, иначе интерфейс станет серым
    if (main[1] < 0.18 || score(main) < 0.08) return null;
    const second = sorted[1] || [(main[0] + 40) % 360, main[1], main[2]];
    const third = sorted[2] || [(main[0] + 300) % 360, main[1], main[2]];
    const vivid = (c, l) => {
      const s = c[1] < 0.12 ? 0.08 : Math.min(0.95, Math.max(0.55, c[1] * 1.25));
      return hsl(c[0], s, l);
    };
    const secondHue = Math.abs(second[0] - main[0]) < 18 && second[1] > 0.12 ? (main[0] + 35) % 360 : second[0];
    return {
      accent: vivid(main, 0.68),
      accent2: vivid([secondHue, Math.max(second[1], main[1] * 0.8), 0], 0.66),
      c1: vivid(main, 0.42),
      c2: vivid(second, 0.4),
      c3: vivid(third, 0.36),
    };
  }
  const DEFAULT_THEME = { accent: '#9d8cff', accent2: '#ff7ab6', c1: '#6d4dff', c2: '#ff4f9a', c3: '#20c9c0' };
  function applyTheme(t) {
    t = t || DEFAULT_THEME;
    const r = document.documentElement.style;
    r.setProperty('--accent', t.accent);
    r.setProperty('--accent-2', t.accent2);
    r.setProperty('--c1', t.c1);
    r.setProperty('--c2', t.c2);
    r.setProperty('--c3', t.c3);
  }

  // ---------- API с кэшем ----------
  const cache = new Map();
  const CACHE_TTL = 5 * 60 * 1000;
  const CACHE_MAX = 180;
  const CACHE_TTLS = new Map([['getSubscription', 30 * 1000]]);
  const CACHEABLE = new Set(['getRelease', 'getArtist', 'getPlaylist', 'search', 'getWaves', 'getLyrics', 'recommendations', 'synthesisPlaylists', 'getSubscription']);
  function cacheSet(key, value) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }
  async function api(method, ...args) {
    const key = CACHEABLE.has(method) ? method + ':' + JSON.stringify(args) : null;
    if (key) {
      const hit = cache.get(key);
      if (hit && Date.now() - hit.t < (CACHE_TTLS.get(method) || CACHE_TTL)) {
        // LRU: активные страницы не вытесняются сотней уникальных поисков.
        cache.delete(key);
        cache.set(key, hit);
        return hit.p;
      }
      cache.delete(key);
    }
    const p = window.zvuk.call(method, ...args);
    if (key) {
      cacheSet(key, { t: Date.now(), p });
      p.catch(() => cache.delete(key));
    }
    return p;
  }
  api.invalidate = (prefix) => {
    for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k);
  };
  // Только размеры для служебного теста: ключи запросов не раскрываются.
  api.auditCache = () => window.__ZG_ARGS__?.screenshot ? { size: cache.size, limit: CACHE_MAX } : null;

  // ---------- Уведомления ----------
  let announceSeq = 0;
  function announce(message) {
    const target = $('#srStatus');
    if (!target) return;
    const seq = ++announceSeq;
    target.textContent = '';
    // Одинаковые сообщения подряд тоже должны объявляться, но гонки отменяются.
    setTimeout(() => {
      if (seq === announceSeq) target.textContent = String(message || '').trim();
    }, 40);
  }
  window.announce = announce;
  function toast(msg, { error = false, iconName = null, ms = 3200 } = {}) {
    const box = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast glass-menu' + (error ? ' err' : '');
    el.setAttribute('role', error ? 'alert' : 'status');
    el.setAttribute('aria-atomic', 'true');
    el.innerHTML = (iconName ? icon(iconName) : '') + `<span>${esc(msg)}</span>`;
    box.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 320);
    }, ms);
  }

  // ---------- Общий фокус диалогов ----------
  function trapFocus(back, { initial = null, onEscape = null } = {}) {
    const dialog = back.matches('[role="dialog"]') ? back : back.querySelector('[role="dialog"]') || back;
    const items = () => [...dialog.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    const focus = (target = initial) => {
      const wanted = typeof target === 'function' ? target() : typeof target === 'string' ? dialog.querySelector(target) : target;
      const first = wanted && wanted.getClientRects ? wanted : items()[0];
      first?.focus({ preventScroll: true });
      return first || null;
    };
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && onEscape) {
        e.preventDefault();
        e.stopPropagation();
        onEscape();
        return;
      }
      if (e.key !== 'Tab') return;
      const list = items();
      if (!list.length) return e.preventDefault();
      const first = list[0], last = list[list.length - 1], active = document.activeElement;
      if (e.shiftKey && (active === first || !dialog.contains(active))) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!e.shiftKey && (active === last || !dialog.contains(active))) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      }
    });
    return { focus, items };
  }
  window.trapFocus = trapFocus;

  // ---------- Контекстное меню ----------
  let menuEl = null;
  let menuTrigger = null;
  function closeMenu(restoreFocus = true) {
    const trigger = menuTrigger;
    menuTrigger = null;
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
    if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }
  const menuItems = (root) => [...root.querySelectorAll('.mi')].filter((el) => !el.disabled && el.getClientRects().length);
  function focusMenuItem(item, root) {
    if (!item) return;
    menuItems(root).forEach((el) => { el.tabIndex = -1; });
    item.tabIndex = 0;
    item.focus({ preventScroll: true });
  }
  document.addEventListener('keydown', (e) => {
    if (!menuEl) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeMenu(true);
      return;
    }
    if (e.key === 'Tab') {
      closeMenu(true);
      return;
    }
    const sub = menuEl.subEl;
    if (e.key === 'ArrowLeft' && sub) {
      e.preventDefault();
      e.stopImmediatePropagation();
      const parent = sub._parentItem;
      sub.remove();
      menuEl.subEl = null;
      if (parent) {
        parent.classList.remove('open');
        parent.setAttribute('aria-expanded', 'false');
        focusMenuItem(parent, menuEl);
      }
      return;
    }
    if (e.key === 'ArrowRight') {
      const item = document.activeElement.closest('.mi');
      if (item?.getAttribute('aria-haspopup') === 'menu') {
        e.preventDefault();
        e.stopImmediatePropagation();
        item.click();
      }
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const current = sub && sub.contains(document.activeElement) ? sub : menuEl;
    const items = menuItems(current);
    if (!items.length) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const at = items.indexOf(document.activeElement);
    let next = at;
    if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else next = (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    focusMenuItem(items[next], current);
  }, true);
  /**
   * items: [{ label, icon, onClick, danger, sub: [...], sep: true, header: html }]
   */
  function openMenu(x, y, items) {
    closeMenu(false);
    const trigger = document.activeElement;
    const layer = $('#menuLayer');
    const build = (list) => {
      const m = document.createElement('div');
      m.className = 'ctx glass-menu';
      m.setAttribute('role', 'menu');
      m.setAttribute('aria-label', 'Контекстное меню');
      for (const it of list) {
        if (it.sep) {
          m.insertAdjacentHTML('beforeend', '<div class="sep" role="separator"></div>');
          continue;
        }
        if (it.header) {
          m.insertAdjacentHTML('beforeend', `<div class="mh" role="presentation">${it.header}</div><div class="sep" role="separator"></div>`);
          continue;
        }
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'mi' + (it.danger ? ' danger' : '');
        b.tabIndex = -1;
        b.setAttribute('role', 'menuitem');
        b.innerHTML = (it.icon ? icon(it.icon) : '<span class="i"></span>') + `<span>${esc(it.label)}</span>` + (it.sub ? icon('chevronRight', 'arrow') : '');
        if (it.sub) {
          b.setAttribute('aria-haspopup', 'menu');
          b.setAttribute('aria-expanded', 'false');
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            m.querySelectorAll('.mi.open').forEach((x) => {
              x.classList.remove('open');
              x.setAttribute('aria-expanded', 'false');
            });
            menuEl.subEl?.remove();
            const sub = build(typeof it.sub === 'function' ? it.sub() : it.sub);
            sub.classList.add('sub');
            sub._parentItem = b;
            b.classList.add('open');
            b.setAttribute('aria-expanded', 'true');
            document.body.appendChild(sub);
            const r = b.getBoundingClientRect();
            place(sub, r.right + 4, r.top - 6, r.left - 4);
            sub.dataset.parent = '1';
            menuEl.subEl = sub;
            focusMenuItem(menuItems(sub)[0], sub);
          });
        } else {
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            closeMenu(true);
            it.onClick && it.onClick();
          });
        }
        m.appendChild(b);
      }
      return m;
    };
    const place = (m, px, py, altX) => {
      const w = m.offsetWidth, h = m.offsetHeight;
      let left = px, top = py;
      if (left + w > innerWidth - 8) left = altX != null ? altX - w : innerWidth - w - 8;
      if (top + h > innerHeight - 8) top = Math.max(8, innerHeight - h - 8);
      m.style.left = Math.max(8, left) + 'px';
      m.style.top = Math.max(8, top) + 'px';
    };
    const m = build(items);
    layer.appendChild(m);
    place(m, x, y);
    menuEl = m;
    menuTrigger = trigger;
    const origRemove = m.remove.bind(m);
    m.remove = () => {
      if (m.subEl) m.subEl.remove();
      origRemove();
    };
    focusMenuItem(menuItems(m)[0], m);
  }
  document.addEventListener('mousedown', (e) => {
    if (menuEl && !e.target.closest('.ctx')) closeMenu(false);
  });
  window.addEventListener('blur', () => closeMenu(false));
  window.addEventListener('resize', () => closeMenu(false));

  // ---------- Модальные окна ----------
  function modal({ title, text = '', input = null, okText = 'Готово', danger = false, cancelText = 'Отмена' }) {
    return new Promise((resolve) => {
      const trigger = document.activeElement;
      const back = document.createElement('div');
      back.className = 'modal-back';
      back.innerHTML = `<form class="modal glass panel" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <h3>${esc(title)}</h3>
        ${text ? `<p>${esc(text)}</p>` : ''}
        ${input !== null ? `<input class="input" maxlength="120" value="${esc(input)}" aria-label="${esc(title)}" />` : ''}
        <div class="btns"><button type="button" class="btn" data-x>${esc(cancelText)}</button><button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(okText)}</button></div>
      </form>`;
      $('#modalLayer').appendChild(back);
      const form = back.querySelector('form');
      const inp = back.querySelector('input');
      let completed = false;
      const done = (v) => {
        if (completed) return;
        completed = true;
        back.remove();
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
        resolve(v);
      };
      const focus = trapFocus(back, { initial: () => inp || form.querySelector('[type=submit]'), onEscape: () => done(null) });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (inp && !inp.value.trim()) return inp.focus();
        done(inp ? inp.value.trim() : true);
      });
      back.querySelector('[data-x]').addEventListener('click', () => done(null));
      back.addEventListener('mousedown', (e) => e.target === back && done(null));
      setTimeout(() => {
        if (!back.isConnected) return;
        focus.focus();
        if (inp) inp.select();
      }, 30);
    });
  }

  // ---------- Слайдер ----------
  function slider(el, { onInput, onCommit }) {
    let dragging = false;
    const clamp = (v) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
    let lastValue = clamp((parseFloat(el.querySelector('.fill')?.style.width) || 0) / 100);
    const isVolume = el.classList.contains('vol');
    el.setAttribute('role', 'slider');
    el.setAttribute('tabindex', '0');
    el.setAttribute('aria-label', isVolume ? 'Громкость' : 'Позиция трека');
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', '100');
    const paint = (v, buf) => {
      lastValue = clamp(v);
      el.querySelector('.fill').style.width = lastValue * 100 + '%';
      el.querySelector('.thumb').style.left = lastValue * 100 + '%';
      el.setAttribute('aria-valuenow', String(Math.round(lastValue * 100)));
      if (isVolume) el.setAttribute('aria-valuetext', `${Math.round(lastValue * 100)}%`);
      else {
        const duration = Player.audio.duration || Player.current?.duration || 0;
        el.setAttribute('aria-valuetext', `${fmtTime(lastValue * duration)} из ${fmtTime(duration)}`);
      }
      if (buf != null && el.querySelector('.buf')) el.querySelector('.buf').style.width = clamp(buf) * 100 + '%';
    };
    paint(lastValue);
    const valueAt = (e) => {
      const r = el.getBoundingClientRect();
      if (!Number.isFinite(e.clientX) || r.width <= 0) return null;
      return clamp((e.clientX - r.left) / r.width);
    };
    const input = (e) => {
      const value = valueAt(e);
      if (value == null) return;
      lastValue = value;
      onInput && onInput(value);
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.isPrimary === false) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      el.classList.add('drag');
      try { el.setPointerCapture(e.pointerId); } catch {}
      input(e);
    });
    el.addEventListener('pointermove', (e) => dragging && input(e));
    const end = (e) => {
      if (!dragging) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = false;
      el.classList.remove('drag');
      if (e.type === 'pointerup') {
        const value = valueAt(e);
        onCommit && onCommit(value == null ? lastValue : value);
      } else onCommit && onCommit(lastValue);
      try { if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId); } catch {}
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('keydown', (e) => {
      if (dragging || e.ctrlKey || e.altKey || e.metaKey) return;
      const duration = Player.audio.duration || Player.current?.duration || 0;
      const smallStep = isVolume || !duration ? 0.01 : Math.min(0.1, 5 / duration);
      const largeStep = isVolume || !duration ? 0.1 : Math.min(0.25, 30 / duration);
      let next = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = lastValue + smallStep;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = lastValue - smallStep;
      else if (e.key === 'PageUp') next = lastValue + largeStep;
      else if (e.key === 'PageDown') next = lastValue - largeStep;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = 1;
      if (next == null) return;
      e.preventDefault();
      e.stopPropagation();
      next = clamp(next);
      paint(next);
      onInput && onInput(next);
      onCommit && onCommit(next);
    });
    return {
      set(v, buf) {
        if (dragging || !Number.isFinite(v)) return;
        paint(v, buf);
      },
      setForce(v) {
        if (!Number.isFinite(v)) return;
        paint(v);
      },
      get dragging() {
        return dragging;
      },
    };
  }

  // ---------- Блик за курсором на стеклянных панелях ----------
  let raf = 0, lastEv = null;
  document.addEventListener('pointermove', (e) => {
    lastEv = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const el = lastEv.target.closest && lastEv.target.closest('.glass');
      // большие панели блик не используют — не трогаем их стили на каждое движение мыши
      if (!el || el.classList.contains('panel')) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', lastEv.clientX - r.left + 'px');
      el.style.setProperty('--my', lastEv.clientY - r.top + 'px');
    });
  });

  // ---------- Синхронизированный текст (LRC) ----------
  function parseLyrics(l) {
    if (!l || !l.text) return null;
    const lines = [];
    const re = /^\s*\[(\d+):(\d+(?:[.,]\d+)?)\]\s*(.*)$/;
    for (const raw of l.text.split(/\r?\n/)) {
      const m = raw.match(re);
      if (m) lines.push({ t: +m[1] * 60 + parseFloat(m[2].replace(',', '.')), text: m[3] });
    }
    if (lines.length > 3) return { synced: true, lines: lines.filter((x, i) => x.text || (lines[i + 1] && lines[i + 1].t - x.t > 4)).sort((a, b) => a.t - b.t) };
    return { synced: false, text: l.text.replace(/^\s*\[[^\]]*\]\s*/gm, '') };
  }

  Object.assign(window, {
    $, $$, esc, img, cover, playlistArt, palette, fmtTime, fmtTotal, plural, tracksWord, year, releaseType, artistsText, artistsLinks,
    debounce, shuffleArr, themeFromPalette, applyTheme, api, toast, openMenu, closeMenu, modal, slider, parseLyrics,
  });
})();
