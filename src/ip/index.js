import { CHANNEL, getSettings, request } from '../shared/client.js';
import { getAuth } from '../shared/auth.js';
import { createLogger } from '../shared/logger.js';
import {
  extractCvFromPath,
  extractSpaceUidFromPath,
  extractUidFromSpaceUrl,
  extractVideoIdFromLocation,
  formatIpLocation,
} from './format.js';
import './ip.css';

const logger = createLogger('IP属地');

const CONFIG_EVENT = 'bili-plus:ip-config';
const READY_EVENT = 'bili-plus:ip-page-ready';
const READ_OPUS_EVENT = 'bili-plus:read-opus-article';
const READ_VIDEO_EVENT = 'bili-plus:read-video-id';
const PROFILE_VISIBLE_EVENT = 'bili-plus:profile-card-visible';
const PROFILE_CHECK_EVENT = 'bili-plus:profile-card-check';
const PROFILE_IP_EVENT = 'bili-plus:profile-card-ip';
const PROFILE_CLEAR_EVENT = 'bili-plus:profile-card-clear';

const HOVER_DEBOUNCE_MS = 350;
const PIN_SVG = '<svg class="bili-plus-space-ip__icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.75C5.38 1.75 3.25 3.82 3.25 6.4C3.25 9.85 8 14.25 8 14.25C8 14.25 12.75 9.85 12.75 6.4C12.75 3.82 10.62 1.75 8 1.75Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><circle cx="8" cy="6.4" r="1.65" stroke="currentColor" stroke-width="1.35"/></svg>';
const CARD_PIN_SVG = '<svg class="bili-plus-card-ip__icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.75C5.38 1.75 3.25 3.82 3.25 6.4C3.25 9.85 8 14.25 8 14.25C8 14.25 12.75 9.85 12.75 6.4C12.75 3.82 10.62 1.75 8 1.75Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><circle cx="8" cy="6.4" r="1.65" stroke="currentColor" stroke-width="1.35"/></svg>';

let settings = {
  ipEnabled: false,
  commentIpEnabled: false,
  spaceIpEnabled: false,
  hoverCardIpEnabled: false,
  contentIpEnabled: false,
};

function isCommentIpOn() {
  return Boolean(settings.ipEnabled && settings.commentIpEnabled);
}

function isSpaceIpOn() {
  return Boolean(settings.ipEnabled && settings.spaceIpEnabled);
}

function isHoverCardIpOn() {
  return Boolean(settings.ipEnabled && settings.hoverCardIpEnabled);
}

function isContentIpOn() {
  return Boolean(settings.ipEnabled && settings.contentIpEnabled);
}

const localSpaceCache = new Map();
const localSpacePending = new Map();
const localVideoCache = new Map();
const localArticleCache = new Map();

let lastHref = location.href;
let spaceSeq = 0;
let activeSpaceVmid = null;
let activeSpaceLocation = '';
let videoSeq = 0;
let activeVideoKey = '';
let activeVideoLocation = '';
let articleSeq = 0;
let activeArticleCv = '';
let activeArticleLocation = '';
let hoverTimer = null;
let pendingHoverMid = '';
let domObserver = null;

function isOwnIpNode(node) {
  return node instanceof Element && Boolean(node.closest('[data-bili-plus-ip]'));
}

function syncPageConfig() {
  document.dispatchEvent(new CustomEvent(CONFIG_EVENT, {
    detail: {
      commentIpEnabled: isCommentIpOn(),
      hoverCardIpEnabled: isHoverCardIpOn(),
    },
  }));
}

function getSpaceUid() {
  if (location.hostname !== 'space.bilibili.com') return null;
  return extractSpaceUidFromPath(location.pathname);
}

async function querySpaceIp(vmid) {
  const auth = getAuth();
  if (!auth?.uid) return '';
  if (localSpaceCache.has(vmid)) return localSpaceCache.get(vmid);
  if (localSpacePending.has(vmid)) return localSpacePending.get(vmid);

  const task = (async () => {
    try {
      const result = await request('ip.space', { uid: auth.uid, vmid });
      const location = formatIpLocation(result?.location);
      if (result?.status === 'ok' || result?.status === 'empty') {
        localSpaceCache.set(vmid, location);
        if (localSpaceCache.size > 200) {
          localSpaceCache.delete(localSpaceCache.keys().next().value);
        }
      }
      return location;
    } catch {
      return '';
    }
  })().finally(() => localSpacePending.delete(vmid));

  localSpacePending.set(vmid, task);
  return task;
}

function removeNodes(selector) {
  document.querySelectorAll(selector).forEach((node) => node.remove());
}

function mountSpaceBadge() {
  if (!isSpaceIpOn() || !activeSpaceVmid || !activeSpaceLocation) {
    removeNodes('[data-bili-plus-ip="space"]');
    return;
  }
  const anchor = document.querySelector('.upinfo-detail__top')
    || document.querySelector('.h-basic > div:first-child')
    || document.querySelector('.h-basic');
  if (!anchor) return;

  let badge = anchor.querySelector('[data-bili-plus-ip="space"]');
  if (!badge) {
    removeNodes('[data-bili-plus-ip="space"]');
    badge = document.createElement('span');
    badge.className = 'bili-plus-space-ip';
    badge.setAttribute('data-bili-plus-ip', 'space');
    badge.innerHTML = `${PIN_SVG}<span class="bili-plus-space-ip__text"></span>`;
    anchor.append(badge);
  }
  const textNode = badge.querySelector('.bili-plus-space-ip__text');
  if (textNode && textNode.textContent !== activeSpaceLocation) {
    textNode.textContent = activeSpaceLocation;
  }
  badge.dataset.vmid = activeSpaceVmid;
}

async function refreshSpaceIp() {
  const vmid = getSpaceUid();
  if (!vmid || !isSpaceIpOn()) {
    activeSpaceVmid = null;
    activeSpaceLocation = '';
    removeNodes('[data-bili-plus-ip="space"]');
    return;
  }
  if (vmid === activeSpaceVmid && activeSpaceLocation) {
    mountSpaceBadge();
    return;
  }
  activeSpaceVmid = vmid;
  activeSpaceLocation = '';
  removeNodes('[data-bili-plus-ip="space"]');

  const seq = ++spaceSeq;
  const ip = await querySpaceIp(vmid);
  if (seq !== spaceSeq || getSpaceUid() !== vmid || !isSpaceIpOn()) return;
  activeSpaceLocation = ip;
  if (ip) mountSpaceBadge();
}

function readCurrentVideoId() {
  if (location.hostname !== 'www.bilibili.com') return null;
  if (!location.pathname.startsWith('/video/') && !location.pathname.startsWith('/list/')) return null;

  const fromUrl = extractVideoIdFromLocation(location);
  if (fromUrl) return fromUrl;

  document.dispatchEvent(new Event(READ_VIDEO_EVENT));
  const bvid = document.documentElement.getAttribute('data-bili-plus-video-bvid') || '';
  const aid = document.documentElement.getAttribute('data-bili-plus-video-aid') || '';
  document.documentElement.removeAttribute('data-bili-plus-video-bvid');
  document.documentElement.removeAttribute('data-bili-plus-video-aid');
  if (bvid) return { bvid };
  if (aid) return { aid };
  return null;
}

function mountVideoIp() {
  if (!isContentIpOn() || !activeVideoKey || !activeVideoLocation) {
    removeNodes('[data-bili-plus-ip="video"]');
    return;
  }
  const pubdateBox = document.querySelector('.video-info-detail-list .pubdate-ip')
    || document.querySelector('.pubdate-ip');
  const pubdateText = pubdateBox?.querySelector('.pubdate-ip-text');
  const fallbackList = !pubdateBox ? document.querySelector('.video-info-detail-list') : null;
  const container = pubdateBox || fallbackList;
  if (!container) return;

  let badge = container.querySelector('[data-bili-plus-ip="video"]');
  if (!badge) {
    removeNodes('[data-bili-plus-ip="video"]');
    badge = document.createElement('span');
    badge.className = pubdateBox ? 'bili-plus-video-ip' : 'bili-plus-video-ip item';
    badge.setAttribute('data-bili-plus-ip', 'video');
    if (pubdateText) {
      pubdateText.insertAdjacentElement('afterend', badge);
    } else {
      container.append(badge);
    }
  }
  if (badge.textContent !== activeVideoLocation) {
    badge.textContent = activeVideoLocation;
  }
}

async function refreshVideoIp() {
  const id = readCurrentVideoId();
  if (!id || !isContentIpOn()) {
    activeVideoKey = '';
    activeVideoLocation = '';
    removeNodes('[data-bili-plus-ip="video"]');
    return;
  }
  const key = id.bvid ? `bvid:${id.bvid}` : `aid:${id.aid}`;
  if (key === activeVideoKey && activeVideoLocation) {
    mountVideoIp();
    return;
  }
  activeVideoKey = key;
  activeVideoLocation = '';
  removeNodes('[data-bili-plus-ip="video"]');

  const seq = ++videoSeq;
  let ip = localVideoCache.get(key);
  if (ip === undefined) {
    try {
      const result = await request('ip.video', id);
      ip = formatIpLocation(result?.location);
      if (result?.status === 'ok' || result?.status === 'empty') {
        localVideoCache.set(key, ip);
      }
    } catch {
      ip = '';
    }
  }
  if (seq !== videoSeq || !isContentIpOn()) return;
  const latest = readCurrentVideoId();
  const latestKey = latest ? (latest.bvid ? `bvid:${latest.bvid}` : `aid:${latest.aid}`) : '';
  if (latestKey !== key) return;
  activeVideoLocation = ip;
  if (ip) mountVideoIp();
}

function readCurrentArticleCv() {
  if (location.hostname !== 'www.bilibili.com') return null;
  const fromPath = extractCvFromPath(location.pathname);
  if (fromPath) return fromPath;
  if (!location.pathname.startsWith('/opus/')) return null;

  document.dispatchEvent(new Event(READ_OPUS_EVENT));
  const cv = document.documentElement.getAttribute('data-bili-plus-opus-cv') || '';
  document.documentElement.removeAttribute('data-bili-plus-opus-cv');
  return /^[1-9]\d{0,19}$/.test(cv) ? cv : null;
}

function mountArticleIp() {
  if (!isContentIpOn() || !activeArticleCv || !activeArticleLocation) {
    removeNodes('[data-bili-plus-ip="article"]');
    return;
  }
  const opusPub = document.querySelector('.opus-module-author__pub');
  const legacyPub = document.querySelector('.article-read-info')
    || document.querySelector('.publish-text')?.parentElement;
  const anchor = opusPub || legacyPub;
  if (!anchor) return;

  let badge = anchor.querySelector('[data-bili-plus-ip="article"]');
  if (!badge) {
    removeNodes('[data-bili-plus-ip="article"]');
    badge = document.createElement('span');
    badge.className = 'bili-plus-article-ip';
    badge.setAttribute('data-bili-plus-ip', 'article');
    anchor.append(badge);
  }
  if (badge.textContent !== activeArticleLocation) {
    badge.textContent = activeArticleLocation;
  }
}

async function refreshArticleIp() {
  const cv = readCurrentArticleCv();
  if (!cv || !isContentIpOn()) {
    activeArticleCv = '';
    activeArticleLocation = '';
    removeNodes('[data-bili-plus-ip="article"]');
    return;
  }
  if (cv === activeArticleCv && activeArticleLocation) {
    mountArticleIp();
    return;
  }
  activeArticleCv = cv;
  activeArticleLocation = '';
  removeNodes('[data-bili-plus-ip="article"]');

  const seq = ++articleSeq;
  let ip = localArticleCache.get(cv);
  if (ip === undefined) {
    try {
      const result = await request('ip.article', { cv });
      ip = formatIpLocation(result?.location);
      if (result?.status === 'ok' || result?.status === 'empty') {
        localArticleCache.set(cv, ip);
      }
    } catch {
      ip = '';
    }
  }
  if (seq !== articleSeq || !isContentIpOn()) return;
  if (readCurrentArticleCv() !== cv) return;
  activeArticleLocation = ip;
  if (ip) mountArticleIp();
}

function isElementVisible(element) {
  if (!element?.isConnected) return false;
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findLightDomHoverCard() {
  const cards = document.querySelectorAll('.bili-user-profile-view, .user-card-m-exp');
  for (const card of cards) {
    if (!isElementVisible(card)) continue;
    const link = card.querySelector('a[href*="space.bilibili.com/"]');
    const mid = link ? extractUidFromSpaceUrl(link.getAttribute('href') || '') : null;
    if (mid) return { card, mid };
  }
  return null;
}

function mountLightDomCardIp(card, mid, location) {
  if (!card?.isConnected || !location) return;
  const link = card.querySelector('a[href*="space.bilibili.com/"]');
  const currentMid = link ? extractUidFromSpaceUrl(link.getAttribute('href') || '') : null;
  if (currentMid !== mid) return;

  const anchor = card.querySelector('.bili-user-profile-view__info__stats')
    || card.querySelector('.bili-user-profile-view__info__header')
    || card.querySelector('.info .social')
    || card.querySelector('.info .user')
    || card.querySelector('.bili-user-profile-view__info')
    || card.querySelector('.info');
  if (!anchor) return;

  let badge = card.querySelector('[data-bili-plus-ip="card"]');
  if (!badge) {
    badge = document.createElement('div');
    badge.className = 'bili-plus-card-ip';
    badge.setAttribute('data-bili-plus-ip', 'card');
    badge.innerHTML = `${CARD_PIN_SVG}<span class="bili-plus-card-ip__text"></span>`;
    if (anchor.matches('.bili-user-profile-view__info__stats, .bili-user-profile-view__info__header, .social, .user')) {
      anchor.insertAdjacentElement('afterend', badge);
    } else {
      anchor.append(badge);
    }
  }
  badge.dataset.mid = mid;
  const textNode = badge.querySelector('.bili-plus-card-ip__text');
  if (textNode && textNode.textContent !== location) {
    textNode.textContent = location;
  }
}

function isShadowProfileVisible(mid) {
  document.dispatchEvent(new CustomEvent(PROFILE_CHECK_EVENT, { detail: { mid } }));
  const visibleMid = document.documentElement.getAttribute('data-bili-plus-card-visible') || '';
  document.documentElement.removeAttribute('data-bili-plus-card-visible');
  return visibleMid === mid;
}

function scheduleHoverCardFetch(mid, isStillVisible, onResolved) {
  if (!isHoverCardIpOn() || !mid || !getAuth()?.uid) return;
  if (localSpaceCache.has(mid)) {
    const cached = localSpaceCache.get(mid);
    if (cached) onResolved(cached);
    return;
  }
  if (pendingHoverMid === mid && hoverTimer) return;
  clearTimeout(hoverTimer);
  pendingHoverMid = mid;
  hoverTimer = setTimeout(async () => {
    hoverTimer = null;
    if (pendingHoverMid !== mid || !isHoverCardIpOn()) return;
    if (!isStillVisible()) return;
    const ip = await querySpaceIp(mid);
    if (!ip || !isHoverCardIpOn()) return;
    if (!isStillVisible()) return;
    onResolved(ip);
  }, HOVER_DEBOUNCE_MS);
}

function scanLightDomHoverCard() {
  if (!isHoverCardIpOn()) {
    removeNodes('[data-bili-plus-ip="card"]');
    return;
  }
  const active = findLightDomHoverCard();
  if (!active) return;

  const existing = active.card.querySelector('[data-bili-plus-ip="card"]');
  if (existing && existing.dataset.mid !== active.mid) {
    existing.remove();
  }
  scheduleHoverCardFetch(
    active.mid,
    () => findLightDomHoverCard()?.mid === active.mid,
    (ip) => {
      const latest = findLightDomHoverCard();
      if (latest?.mid === active.mid) {
        mountLightDomCardIp(latest.card, active.mid, ip);
      }
    },
  );
}

function handleRouteOrDomUpdate() {
  if (location.href !== lastHref) {
    lastHref = location.href;
    void refreshSpaceIp();
    void refreshVideoIp();
    void refreshArticleIp();
    return;
  }
  if (activeSpaceVmid && activeSpaceLocation) mountSpaceBadge();
  if (activeVideoKey && activeVideoLocation) mountVideoIp();
  if (activeArticleCv && activeArticleLocation) mountArticleIp();
  scanLightDomHoverCard();
}

function startObservers() {
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      handleRouteOrDomUpdate();
    });
  };

  domObserver?.disconnect();
  domObserver = new MutationObserver((mutations) => {
    const relevant = mutations.some((mutation) => {
      if (mutation.type === 'attributes') {
        const target = mutation.target;
        return target instanceof Element
          && !isOwnIpNode(target)
          && Boolean(target.closest('.bili-user-profile, .bili-user-profile-view, .user-card-m-exp'));
      }
      return [...mutation.addedNodes, ...mutation.removedNodes].some((node) => !isOwnIpNode(node));
    });
    if (relevant) schedule();
  });

  if (document.body) {
    domObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
  }

  window.addEventListener('popstate', schedule);
  window.addEventListener('hashchange', schedule);
  window.navigation?.addEventListener?.('navigatesuccess', schedule);
}

document.addEventListener(READY_EVENT, () => {
  syncPageConfig();
});

document.addEventListener(PROFILE_VISIBLE_EVENT, (event) => {
  const mid = typeof event?.detail?.mid === 'string' ? event.detail.mid : '';
  if (!/^[1-9]\d{0,19}$/.test(mid)) return;
  scheduleHoverCardFetch(
    mid,
    () => isShadowProfileVisible(mid),
    (location) => {
      document.dispatchEvent(new CustomEvent(PROFILE_IP_EVENT, { detail: { mid, location } }));
    },
  );
});

chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.channel !== CHANNEL || message.type !== 'ip.stateUpdated') return false;
  const next = message.payload?.settings;
  if (next && typeof next === 'object') {
    settings = { ...settings, ...next };
  }
  if (message.payload?.authChanged) {
    localSpaceCache.clear();
    activeSpaceVmid = null;
    activeSpaceLocation = '';
    removeNodes('[data-bili-plus-ip="space"]');
    removeNodes('[data-bili-plus-ip="card"]');
    document.dispatchEvent(new Event(PROFILE_CLEAR_EVENT));
  }
  syncPageConfig();
  void refreshSpaceIp();
  void refreshVideoIp();
  void refreshArticleIp();
  scanLightDomHoverCard();
  reply({ ok: true, data: null });
  return false;
});

async function init() {
  try {
    settings = { ...settings, ...await getSettings() };
  } catch (error) {
    logger.warn('读取 IP 属地设置失败', error);
    return;
  }
  syncPageConfig();
  startObservers();
  await Promise.all([
    refreshSpaceIp(),
    refreshVideoIp(),
    refreshArticleIp(),
  ]);
  scanLightDomHoverCard();
}

void init();
