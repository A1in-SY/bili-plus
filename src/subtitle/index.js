import { getSettings, request } from '../shared/client.js';
import { createLogger } from '../shared/logger.js';
import { encWbi, extractWbiKey, parseWbiImgUrls } from '../shared/wbi.js';

(function () {
  'use strict';

  const logger = createLogger('字幕');

  function checkAborted(signal) {
    if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
  }

  /** 页面会话结束时停止等待后台结果。 */
  function requestWithSignal(type, payload, signal) {
    checkAborted(signal);
    const pending = request(type, payload);
    if (!signal) return pending;
    return new Promise((resolve, reject) => {
      const finish = (fn, value) => {
        signal.removeEventListener('abort', abort);
        fn(value);
      };
      const abort = () => finish(reject, new DOMException('请求已取消', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
      pending.then((value) => finish(resolve, value), (error) => finish(reject, error));
    });
  }

  async function readPage(payload, signal) {
    try {
      return await requestWithSignal('subtitle.page', payload, signal);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      return null;
    }
  }

  // ==================== WBI 签名 ====================

  let wbiCache = { key: '', expire: 0, source: '' };

  function cacheWbiKey(key, source) {
    if (!key) return false;
    wbiCache = {
      key,
      expire: Date.now() + 30 * 60 * 1000,
      source,
    };
    return true;
  }

  function cacheWbi(imgUrl, subUrl, source) {
    return cacheWbiKey(extractWbiKey(imgUrl, subUrl), source);
  }

  async function readPageWbi(signal) {
    const values = [await readPage({ operation: 'wbi' }, signal)];
    try { values.push(localStorage.getItem('wbi_img_urls')); } catch (e) { /* 存储可能被禁用 */ }
    for (const value of values) {
      if (cacheWbiKey(parseWbiImgUrls(value), 'page')) return true;
    }
    return false;
  }

  /**
   * 取得 WBI mixinKey（未登录也会返回，因此无需登录即可拿到密钥）。
   * @returns {Promise<string>}
   */
  async function getMixinKey(signal, refresh = false) {
    checkAborted(signal);
    if (!refresh && wbiCache.key && Date.now() < wbiCache.expire) {
      return wbiCache.key;
    }
    if (!refresh && await readPageWbi(signal)) {
      return wbiCache.key;
    }

    const res = await apiGet('https://api.bilibili.com/x/web-interface/nav', signal);
    const img = res && res.data && res.data.wbi_img;
    if (!img || !cacheWbi(img.img_url, img.sub_url, 'nav')) throw new Error('无法获取 WBI 签名密钥');
    return wbiCache.key;
  }

  // ==================== 网络请求 ====================

  /**
   * 优先使用网页请求，失败时由扩展后台按端点的凭证策略请求。
   * @param {string} url
   * @returns {Promise<any>}
   */
  async function apiGet(url, signal, credentials = 'include') {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, 15000);
    try {
      const r = await fetch(url, {
        credentials,
        headers: { Accept: 'application/json, text/plain, */*' },
        signal: controller.signal,
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
      return requestWithSignal('subtitle.fetch', { url }, signal);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
    }
  }

  // ==================== 视频信息 ====================

  /**
   * 从地址栏取 bvid（支持 /video/BVxxx 与 /list/*?bvid=BVxxx）。
   * @returns {string|null}
   */
  function getBvidFromUrl() {
    const m = location.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/);
    if (m) return m[1];
    return location.pathname.startsWith('/list/') ? new URLSearchParams(location.search).get('bvid') : null;
  }

  /**
   * 解析当前视频的 bvid / cid。
   * @returns {Promise<{bvid: string, cid: number, title: string, part: string|null, source: string}>}
   */
  async function resolveTarget(signal) {
    checkAborted(signal);
    const bvid = getBvidFromUrl();
    if (!bvid) throw new Error('当前页面不是视频页（地址栏里没有 BV 号）');

    const page = Number(new URLSearchParams(location.search).get('p')) || 1;
    const key = pageKey();
    const fromState = await readPage({ operation: 'target', bvid, page }, signal);
    checkPage(key, signal);
    if (fromState) {
      return fromState;
    }

    const res = await apiGet(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, signal);
    checkPage(key, signal);
    if (!res || res.code !== 0 || !res.data) {
      throw new Error(`获取视频信息失败: code=${res && res.code} msg=${res && res.message}`);
    }
    const pages = res.data.pages || [];
    const hit = pages.find((p) => p.page === page);
    if (!hit || !hit.cid) throw new Error('未能解析视频 cid');
    return { bvid, cid: hit.cid, title: res.data.title, part: hit.part || null, source: 'view API' };
  }

  // ==================== 字幕接口 ====================

  function checkPage(key, signal) {
    checkAborted(signal);
    if (pageKey() !== key) throw new DOMException('视频已切换', 'AbortError');
  }

  /**
   * 抓取字幕轨列表（依赖网页端登录态）。
   * @param {{bvid: string, cid: number}} target
   * @returns {Promise<Array<{lan: string, lan_doc: string, subtitle_url: string}>>}
   */
  async function fetchTracks(target, signal) {
    const key = pageKey();
    const { bvid, cid } = target;
    let res = await readPage({ operation: 'tracks', bvid, cid }, signal);
    checkPage(key, signal);
    if (res?.stale) throw new DOMException('视频已切换', 'AbortError');
    if (!res) {
      const request = async (refresh = false) => {
        const mixinKey = await getMixinKey(signal, refresh);
        checkPage(key, signal);
        const qs = encWbi({ bvid, cid }, mixinKey);
        return apiGet(`https://api.bilibili.com/x/player/wbi/v2?${qs}`, signal);
      };
      res = await request();
      checkPage(key, signal);
      if (res?.code === -403 && wbiCache.source === 'page') {
        res = await request(true);
        checkPage(key, signal);
      }
    }

    if (!res) throw new Error('字幕接口无响应');
    if (res.code === -101) throw new Error('登录态无效，请先在网页端登录 B站');
    if (res.code !== 0) throw new Error(`字幕接口返回 ${res.code}：${res.message || ''}`);

    const subtitle = (res.data && res.data.subtitle) || {};
    const tracks = (subtitle.subtitles || []).filter((t) => t && t.subtitle_url).map((t) => ({ ...t }));

    if (!tracks.length) {
      throw new Error(
        res.data && res.data.need_login_subtitle
          ? '未取到字幕：该视频没有字幕轨，或登录态已失效'
          : '该视频没有可用字幕（UP 未上传字幕，也没有 AI 字幕）'
      );
    }
    return tracks;
  }

  const bodyCache = new Map();
  const MAX_BODY_CACHE = 8;

  /**
   * 读取字幕正文，复用本页最近导出过的八条字幕。
   * @param {{subtitle_url: string}} track
   * @param {AbortSignal} [signal]
   * @param {{bvid: string, cid: number}} [target]
   * @returns {Promise<Array<{from: number, to: number, content: string}>>}
   */
  async function fetchBody(track, signal, target) {
    checkAborted(signal);
    const url = track.subtitle_url.startsWith('//') ? `https:${track.subtitle_url}` : track.subtitle_url;
    const cacheKey = `${target?.bvid || ''}:${target?.cid || ''}:${url}`;
    if (bodyCache.has(cacheKey)) {
      const cached = bodyCache.get(cacheKey);
      bodyCache.delete(cacheKey);
      bodyCache.set(cacheKey, cached);
      return cached;
    }
    // 字幕 CDN 使用签名 URL，携带 Cookie 会被其 CORS 策略拒绝。
    const credentials = /(^|\.)hdslb\.com$/i.test(new URL(url).hostname) ? 'omit' : 'include';
    const res = await apiGet(url, signal, credentials);
    checkAborted(signal);
    if (!res || !Array.isArray(res.body) || !res.body.length) throw new Error('字幕内容为空');
    bodyCache.set(cacheKey, res.body);
    while (bodyCache.size > MAX_BODY_CACHE) bodyCache.delete(bodyCache.keys().next().value);
    return res.body;
  }

  // ==================== 格式转换 ====================

  /**
   * 秒 -> SRT 时间戳。
   * @param {number} seconds
   * @returns {string}
   */
  function srtTime(seconds) {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
  }

  /**
   * 字幕 -> SRT。
   * @param {Array<{from: number, to: number, content: string}>} body
   * @returns {string}
   */
  function toSrt(body) {
    return body
      .map((line, i) => `${i + 1}\n${srtTime(line.from)} --> ${srtTime(line.to)}\n${String(line.content).trim()}\n`)
      .join('\n');
  }

  /**
   * 字幕 -> 纯文本，超过 2 秒的停顿或单段过长时另起一段。
   * @param {Array<{from: number, to: number, content: string}>} body
   * @returns {string}
   */
  function toText(body) {
    const paras = [];
    let cur = '';
    let prevEnd = null;
    for (const line of body) {
      const text = String(line.content).trim();
      if (!text) continue;
      if (prevEnd !== null && (line.from - prevEnd > 2 || cur.length > 260)) {
        paras.push(cur);
        cur = '';
      }
      // 英文字幕常按时间拆句，拼接时保留词边界；中文仍直接衔接。
      const needsSpace = /[\p{Script=Latin}\p{N}.,!?;:]$/u.test(cur) && /^[\p{Script=Latin}\p{N}]/u.test(text);
      cur += needsSpace ? ` ${text}` : text;
      prevEnd = line.to;
    }
    if (cur) paras.push(cur);
    return `${paras.join('\n\n')}\n`;
  }

  // ==================== 下载 ====================

  /**
   * 文件名安全化。
   * @param {string} name
   * @returns {string}
   */
  function safeName(name) {
    return String(name || 'subtitle').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, 100);
  }

  /**
   * 触发浏览器下载。
   * @param {string} filename
   * @param {string} text
   */
  function download(filename, text) {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.hidden = true;
    // 下载点击保留在面板内，避免被「点击外部关闭」当成离开面板。
    (document.getElementById(PANEL_ID) || document.body).appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ==================== 界面 ====================

  const PANEL_ID = 'bse-panel';
  const STYLE_ID = 'bse-style';
  const ITEM_FLAG = 'bse-menu-item';
  const NATIVE_PANEL = '.bpx-player-ctrl-subtitle-menu.bui-panel';
  const CSS = `
    /* BUI 仅在字幕主菜单激活时扩容；设置页直接使用播放器写入的尺寸。
       不改原生 top、transform，也不等待动画结束后补布局。 */
    .bse-native-menu .bui-panel-wrap { transition-property: width !important; }
    .bse-native-menu .bui-panel-wrap:has(> .bui-panel-move > .bse-native-page.bui-panel-item-active) {
      height: var(--bse-menu-height) !important;
    }
    .bse-native-page { height: var(--bse-menu-height) !important; }
    .${ITEM_FLAG}:focus-visible { outline: 1px solid #00aeec; outline-offset: -2px; }
    #${PANEL_ID} { position: fixed; z-index: 2147483001; box-sizing: border-box;
      width: 266px; max-width: calc(100vw - 24px); max-height: calc(100vh - 24px); overflow: auto;
      border: 0; border-radius: 2px; background: rgba(20,20,20,.9); color: #fff; box-shadow: none;
      font: 400 12px/22px "PingFang SC", HarmonyOS_Regular, "Helvetica Neue", "Microsoft YaHei", sans-serif;
      text-align: left; overscroll-behavior: contain; color-scheme: dark; }
    #${PANEL_ID} *, #${PANEL_ID} *::before, #${PANEL_ID} *::after { box-sizing: border-box; }
    #${PANEL_ID} [hidden] { display: none !important; }
    #${PANEL_ID} .bse-head { display: flex; align-items: center; justify-content: space-between;
      min-height: 40px; padding: 0 20px; gap: 8px; }
    #${PANEL_ID} .bse-meta { color: rgba(255,255,255,.5); white-space: nowrap; }
    #${PANEL_ID} .bse-body { padding: 0 20px; }
    #${PANEL_ID} .bse-row { padding: 8px 0; min-height: 42px; border-top: 1px solid rgba(255,255,255,.1); }
    #${PANEL_ID} .bse-track { display: flex; align-items: center; gap: 8px; }
    #${PANEL_ID} .bse-lan { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #${PANEL_ID} button { appearance: none; font: inherit; text-align: center; cursor: pointer; }
    #${PANEL_ID} .bse-button { flex-shrink: 0; height: 22px; min-width: 40px; padding: 0 7px;
      border: 1px solid rgba(255,255,255,.2); border-radius: 2px; background: transparent;
      color: inherit; line-height: 20px; }
    #${PANEL_ID} .bse-button:hover:not(:disabled) { color: #00aeec; border-color: #00aeec; }
    #${PANEL_ID} button:disabled { opacity: .5; cursor: default; }
    #${PANEL_ID} button:focus-visible {
      outline: 1px solid #00aeec; outline-offset: 2px; }
    #${PANEL_ID} .bse-empty { padding: 12px 0 16px; color: rgba(255,255,255,.7); overflow-wrap: anywhere; }
    #${PANEL_ID} .bse-empty p { margin: 0 0 10px; }
    #${PANEL_ID} .bse-feedback { margin: 6px 0 0; font-size: 12px; line-height: 18px;
      color: rgba(255,255,255,.7); overflow-wrap: anywhere; }
    #${PANEL_ID} .bse-error { color: #ff7b7b; }
  `;

  let playerObserver = null;
  let observedPlayer = null;
  let nativeObserver = null;
  let observedMenu = null;
  let injectQueued = false;
  let activeSession = null;

  function findPlayer() {
    return document.querySelector('.bpx-player-container') || document.querySelector('#bilibili-player, #playerWrap, .bilibili-player');
  }

  function isReallyVisible(el) {
    if (!el || !el.isConnected || !el.getClientRects().length) return false;
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const cs = getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    }
    return true;
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function findSubtitlePanel() {
    return findPlayer()?.querySelector(NATIVE_PANEL) || null;
  }

  /** 提前注入隐藏菜单，尺寸跟随 BUI 的主菜单配置；不缓存动画中的矩形。 */
  function syncNativeMenu() {
    const panel = findSubtitlePanel();
    if (panel !== observedMenu) {
      nativeObserver?.disconnect();
      observedMenu = panel;
      if (panel) {
        nativeObserver = new MutationObserver(scheduleInject);
        nativeObserver.observe(panel, { childList: true, subtree: true, attributes: true,
          attributeFilter: ['style', 'class'] });
      }
    }
    if (!panel) return;
    const settings = panel.querySelector(`.bpx-player-ctrl-subtitle-setting:not(.${ITEM_FLAG})`);
    const page = settings?.closest('.bui-panel-item');
    if (!settings || !page) return;
    let node = page.querySelector(`.${ITEM_FLAG}`);
    if (!node) {
      node = document.createElement('div');
      node.className = `${settings.className} ${ITEM_FLAG}`;
      node.textContent = '导出字幕';
      node.setAttribute('role', 'button');
      node.tabIndex = 0;
      node.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        runExportFlow(node);
      });
      node.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          ev.stopPropagation();
          node.click();
        }
      });
      settings.after(node);
    }
    const baseHeight = parseFloat(page.style.height);
    const cs = getComputedStyle(settings);
    const rowHeight = settings.offsetHeight || parseFloat(cs.height) || 40;
    const extra = rowHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
    if (!Number.isFinite(baseHeight)) return;
    const height = `${baseHeight + extra}px`;
    if (panel.style.getPropertyValue('--bse-menu-height') !== height) panel.style.setProperty('--bse-menu-height', height);
    if (!page.classList.contains('bse-native-page')) page.classList.add('bse-native-page');
    if (!panel.classList.contains('bse-native-menu')) panel.classList.add('bse-native-menu');
  }

  function scheduleInject() {
    if (injectQueued) return;
    injectQueued = true;
    queueMicrotask(() => {
      injectQueued = false;
      try { syncNativeMenu(); } catch (e) { logger.warn('注入字幕菜单失败', e); }
    });
  }

  function watchPlayer() {
    const player = findPlayer();
    if (player === observedPlayer) return;
    playerObserver?.disconnect();
    nativeObserver?.disconnect();
    observedMenu = null;
    observedPlayer = player;
    if (activeSession) closePanel();
    if (!player) return;
    playerObserver = new MutationObserver(scheduleInject);
    playerObserver.observe(player, { childList: true, subtree: true });
    scheduleInject();
  }

  function pageKey() {
    const params = new URLSearchParams(location.search);
    return `${getBvidFromUrl() || ''}:${Number(params.get('p')) || 1}:${params.get('cid') || ''}`;
  }

  function isCurrent(session) {
    return !!session && activeSession === session && session.panel.isConnected && session.key === pageKey();
  }

  function later(session, callback, delay = 3000) {
    const timer = setTimeout(() => {
      session.timers.delete(timer);
      if (isCurrent(session)) callback();
    }, delay);
    session.timers.add(timer);
  }

  function panelHost() {
    return document.fullscreenElement || document.webkitFullscreenElement || document.body;
  }

  function closePanel(restoreFocus = false) {
    const session = activeSession;
    if (!session) return;
    activeSession = null;
    session.controller.abort();
    session.timers.forEach(clearTimeout);
    session.resizeObserver?.disconnect();
    session.panel.remove();
    if (restoreFocus && session.trigger?.isConnected) session.trigger.focus({ preventScroll: true });
  }

  /** 采用原生菜单的右下角锚点；窗口、滚动和全屏变化后重新定位。 */
  function positionPanel(panel) {
    if (!panel.isConnected) return;
    const native = findSubtitlePanel();
    const box = findPlayer()?.querySelector('.bpx-player-ctrl-subtitle-box');
    const btn = findPlayer()?.querySelector('.bpx-player-ctrl-subtitle');
    const playerRect = findPlayer()?.getBoundingClientRect();
    let right = window.innerWidth - 12;
    let bottom = window.innerHeight - 80;
    if (native && isReallyVisible(native)) {
      const rect = native.getBoundingClientRect();
      right = rect.right;
      bottom = rect.bottom;
    } else if (btn && playerRect) {
      const rect = btn.getBoundingClientRect();
      const cs = box && getComputedStyle(box);
      right = rect.right - (parseFloat(cs?.right) || 0);
      bottom = rect.bottom - (parseFloat(cs?.bottom) || 41);
    } else if (playerRect?.width) {
      right = playerRect.right - 20;
      bottom = playerRect.bottom - 60;
    }
    bottom = Math.max(80, Math.min(bottom, window.innerHeight - 12));
    panel.style.maxHeight = `${bottom - 12}px`;
    panel.style.left = `${Math.round(Math.max(12, Math.min(right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 12)))}px`;
    panel.style.top = `${Math.round(Math.max(12, bottom - panel.offsetHeight))}px`;
  }

  function refreshPanelPosition() {
    const session = activeSession;
    if (!session) return;
    if (!isCurrent(session)) { closePanel(); return; }
    if (session.panel.parentElement !== panelHost()) panelHost().appendChild(session.panel);
    positionPanel(session.panel);
  }

  function openPanel(trigger) {
    injectStyle();
    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '导出字幕');
    panel.tabIndex = -1;
    panel.innerHTML = '<div class="bse-head"><span>导出字幕</span><span class="bse-meta"></span></div>' +
      '<div class="bse-body" aria-busy="true"></div>';
    const session = { panel, trigger, key: pageKey(), controller: new AbortController(), timers: new Set(), loadId: 0 };
    activeSession = session;
    const native = findSubtitlePanel();
    if (native) {
      const cs = getComputedStyle(native);
      for (const prop of ['background-color', 'color', 'border-radius', 'font-family', 'font-size', 'line-height']) {
        panel.style.setProperty(prop, cs.getPropertyValue(prop));
      }
    }
    // 挂在全屏播放器内部时，阻止按钮操作触发播放器快捷键或播放/暂停。
    panel.addEventListener('click', (ev) => ev.stopPropagation());
    panel.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Escape') { ev.preventDefault(); closePanel(true); }
    });
    panelHost().appendChild(panel);
    session.resizeObserver = new ResizeObserver(() => positionPanel(panel));
    session.resizeObserver.observe(panel);
    if (findPlayer()) session.resizeObserver.observe(findPlayer());
    positionPanel(panel);
    panel.focus({ preventScroll: true });
    return session;
  }

  function showLoadState(session, message, failed = false) {
    if (!isCurrent(session)) return;
    const body = session.panel.querySelector('.bse-body');
    body.replaceChildren();
    body.setAttribute('aria-busy', String(!failed));
    const state = document.createElement('div');
    state.className = 'bse-empty';
    state.setAttribute('role', 'status');
    const text = document.createElement('p');
    text.textContent = message;
    state.appendChild(text);
    if (failed) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'bse-button';
      retry.textContent = '重试';
      retry.addEventListener('click', () => loadTracks(session));
      state.appendChild(retry);
    }
    body.appendChild(state);
    positionPanel(session.panel);
  }

  async function loadTracks(session) {
    const loadId = ++session.loadId;
    showLoadState(session, '正在读取字幕…');
    try {
      const signal = session.controller.signal;
      const target = await resolveTarget(signal);
      if (!isCurrent(session) || loadId !== session.loadId) return;
      const tracks = await fetchTracks(target, signal);
      if (!isCurrent(session) || loadId !== session.loadId) return;
      renderTracks(session, tracks, target);
    } catch (e) {
      if (!isCurrent(session) || loadId !== session.loadId || e.name === 'AbortError') return;
      logger.error('读取字幕失败', e);
      showLoadState(session, e.message, true);
    }
  }

  function runExportFlow(trigger) {
    if (activeSession) { closePanel(); return; }
    const session = openPanel(trigger);
    loadTracks(session);
  }

  function renderTracks(session, tracks, target) {
    const body = session.panel.querySelector('.bse-body');
    body.replaceChildren();
    body.setAttribute('aria-busy', 'false');
    session.panel.querySelector('.bse-meta').textContent = `${tracks.length} 条字幕`;
    tracks.forEach((track) => {
      const row = document.createElement('div');
      row.className = 'bse-row';
      const controls = document.createElement('div');
      controls.className = 'bse-track';
      const lan = document.createElement('span');
      lan.className = 'bse-lan';
      lan.textContent = track.lan_doc || track.lan || '字幕';
      lan.title = lan.textContent;
      controls.appendChild(lan);
      const feedback = document.createElement('div');
      feedback.className = 'bse-feedback';
      feedback.setAttribute('role', 'status');
      feedback.hidden = true;
      ['srt', 'txt'].forEach((fmt) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'bse-button';
        button.textContent = fmt.toUpperCase();
        button.setAttribute('aria-label', `导出${lan.textContent} ${fmt.toUpperCase()}`);
        button.title = fmt === 'srt' ? '带时间轴的字幕文件' : '纯文本';
        button.addEventListener('click', () => exportTrack(session, track, fmt, target, row, button));
        controls.appendChild(button);
      });
      row.append(controls, feedback);
      body.appendChild(row);
    });
    positionPanel(session.panel);
  }

  async function exportTrack(session, track, fmt, target, row, button) {
    if (!isCurrent(session)) return;
    const buttons = Array.from(row.querySelectorAll('button'));
    const feedback = row.querySelector('.bse-feedback');
    feedback.hidden = true;
    buttons.forEach((b) => { b.disabled = true; });
    button.textContent = '读取中';
    row.setAttribute('aria-busy', 'true');
    try {
      const body = await fetchBody(track, session.controller.signal, target);
      if (!isCurrent(session)) return;
      const text = fmt === 'srt' ? toSrt(body) : toText(body);
      const base = safeName([target.title, target.part].filter(Boolean).join('_'));
      const filename = `${base}_${safeName(track.lan_doc || track.lan)}.${fmt}`;
      download(filename, text);
      feedback.textContent = `${fmt.toUpperCase()} 已导出`;
      feedback.className = 'bse-feedback';
      feedback.hidden = false;
      const token = {};
      row.feedbackToken = token;
      later(session, () => { if (row.feedbackToken === token) feedback.hidden = true; });
    } catch (e) {
      if (!isCurrent(session) || e.name === 'AbortError') return;
      row.feedbackToken = null;
      logger.error('导出字幕失败', e);
      feedback.textContent = `导出失败：${e.message}。点击格式按钮重试。`;
      feedback.className = 'bse-feedback bse-error';
      feedback.hidden = false;
    } finally {
      button.textContent = fmt.toUpperCase();
      buttons.forEach((b) => { b.disabled = false; });
      row.setAttribute('aria-busy', 'false');
    }
  }

  // ==================== 启动与 SPA 适配 ====================

  async function start() {
    const settings = await getSettings();
    if (!settings.subtitleEnabled) return;

    setInterval(() => {
      try {
        if (!document.body) return;
        injectStyle();
        watchPlayer();
        scheduleInject();
        refreshPanelPosition();
      } catch (e) {
        logger.warn('维护任务异常', e);
      }
    }, 500);

    document.addEventListener('click', (ev) => {
      const panel = document.getElementById(PANEL_ID);
      if (!panel) return;
      if (panel.contains(ev.target) || activeSession?.trigger?.contains(ev.target)) return;
      closePanel();
    }, true);

    window.addEventListener('resize', refreshPanelPosition);
    window.addEventListener('scroll', refreshPanelPosition, { passive: true, capture: true });
    document.addEventListener('fullscreenchange', refreshPanelPosition);
    document.addEventListener('webkitfullscreenchange', refreshPanelPosition);
    window.addEventListener('popstate', refreshPanelPosition);

    const initPlayer = () => {
      injectStyle();
      watchPlayer();
    };
    if (document.body) initPlayer();
    else document.addEventListener('DOMContentLoaded', initPlayer, { once: true });
  }

  start().catch((error) => logger.error('启动失败', error));
})();
