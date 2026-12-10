import { CHANNEL, getSettings, request } from '../shared/client.js';
import { createLogger } from '../shared/logger.js';
import { cleanShareContent, formatShareLinkLabel, isChargingBlockText } from './share-content.js';
import { isLotteryResult } from './match.js';
import './dynamic.css';

const logger = createLogger('动态');

const cardSelector = '.bili-dyn-list__item';
const bodySelector = ':scope > .bili-dyn-item > .bili-dyn-item__main > .bili-dyn-item__body';
const collapsedAttribute = 'data-bili-plus-lottery-collapsed';
const toggleAttribute = 'data-bili-plus-lottery-toggle';
const pageIdAttribute = 'data-bili-plus-dynamic-id';
const chargingAttribute = 'data-bili-plus-charging';
const chargingLightboxAttribute = 'data-bili-plus-charging-lightbox';
const chargingSelector = '.dyn-blocked-mask';
const feedCollapseThreshold = 256;
let lotteryResultEnabled = false;
let chargingContentEnabled = false;

const ICONS = Object.freeze({
  bolt: '<svg class="bili-plus-charging__badge-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9.15 1.85L3.65 8.85H7.75L6.85 14.15L12.35 7.15H8.25L9.15 1.85Z" fill="currentColor"/></svg>',
  retry: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13 8A5 5 0 1 1 11.54 4.46" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M11.75 2.25V4.85H9.15" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.25 6.25L8 10L11.75 6.25" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  zoom: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7.25" cy="7.25" r="4.5" stroke="currentColor" stroke-width="1.4"/><path d="M10.6 10.6L13.5 13.5M7.25 5.35V9.15M5.35 7.25H9.15" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  external: '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M9.5 2.75H13.25V6.5M13 3L7.5 8.5M11.75 9.25V11.65C11.75 12.53 11.03 13.25 10.15 13.25H4.35C3.47 13.25 2.75 12.53 2.75 11.65V5.85C2.75 4.97 3.47 4.25 4.35 4.25H6.75" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M4.5 4.5L13.5 13.5M13.5 4.5L4.5 13.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
});

function readId(card, body) {
  const dataId = card.getAttribute('data-did');
  if (dataId && /^\d+$/.test(dataId)) return dataId;

  const item = body.closest('.bili-dyn-item');
  item.dispatchEvent(new Event('bili-plus:read-dynamic-id'));
  const pageId = item.getAttribute(pageIdAttribute);
  item.removeAttribute(pageIdAttribute);
  return pageId && /^\d+$/.test(pageId) ? pageId : null;
}

function currentList() {
  const { hostname, pathname, search } = location;
  if (hostname === 't.bilibili.com' && pathname === '/') return pathname + search;
  if (hostname === 'space.bilibili.com' && /^\/\d+\/dynamic\/?$/.test(pathname)) {
    return pathname.replace(/\/$/, '') + search;
  }
  return null;
}

function currentText(body) {
  const content = body.querySelector(':scope > .bili-dyn-content');
  const description = content?.querySelector(':scope > .bili-dyn-content__forw__desc[data-orig="0"]') ||
    content?.querySelector(':scope > .bili-dyn-content__orig > .bili-dyn-content__orig__desc[data-module="desc"][data-orig="0"]');
  const text = description?.querySelector('.bili-rich-text__content');
  if (!text) return '';
  if (!text.querySelector('.bili-rich-text__action')) return text.textContent;

  const copy = text.cloneNode(true);
  copy.querySelectorAll('.bili-rich-text__action').forEach((action) => action.remove());
  return copy.textContent;
}

function setExpanded(item, expanded) {
  item.expanded = expanded;
  const { button, body } = item;
  button.setAttribute('aria-expanded', String(expanded));
  button.textContent = expanded ? '收起抽奖结果' : '抽奖结果 · 展开';
  body.toggleAttribute(collapsedAttribute, !expanded);
}

function findChargingId(card) {
  const html = card.innerHTML || '';
  return html.match(/businessId=(\d+)/u)?.[1] || html.match(/\/(?:opus|dynamic)\/(\d+)/u)?.[1] || null;
}

function isOwnUiNode(node) {
  if (!(node instanceof Element)) return false;
  return Boolean(
    node.closest(`[${chargingAttribute}]`)
    || node.closest(`[${chargingLightboxAttribute}]`)
    || node.closest(`[${toggleAttribute}]`),
  );
}

let activeLightbox = null;

function closeChargingLightbox() {
  if (!activeLightbox) return;
  const { overlay, onKeyDown, trigger } = activeLightbox;
  activeLightbox = null;
  window.removeEventListener('keydown', onKeyDown, true);
  overlay.remove();
  if (trigger?.isConnected) trigger.focus();
}

function openChargingLightbox(src, trigger) {
  if (!src) return;
  closeChargingLightbox();
  const overlay = document.createElement('div');
  overlay.className = 'bili-plus-charging-lightbox';
  overlay.setAttribute(chargingLightboxAttribute, 'true');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '预览充电专属动态图片');
  overlay.innerHTML = `
    <button type="button" class="bili-plus-charging-lightbox__btn" aria-label="关闭图片预览">${ICONS.close}</button>
    <div class="bili-plus-charging-lightbox__stage">
      <img class="bili-plus-charging-lightbox__img" alt="充电专属动态图片" referrerpolicy="no-referrer">
    </div>
    <div class="bili-plus-charging-lightbox__bar">
      <span class="bili-plus-charging-lightbox__meta" hidden></span>
      <a class="bili-plus-charging-lightbox__open" target="_blank" rel="noopener noreferrer">
        ${ICONS.external}<span>在新标签页打开原图</span>
      </a>
    </div>
  `;
  const img = overlay.querySelector('.bili-plus-charging-lightbox__img');
  const meta = overlay.querySelector('.bili-plus-charging-lightbox__meta');
  const openLink = overlay.querySelector('.bili-plus-charging-lightbox__open');
  const closeBtn = overlay.querySelector('.bili-plus-charging-lightbox__btn');
  img.src = src;
  openLink.href = src;
  img.addEventListener('load', () => {
    if (img.naturalWidth && img.naturalHeight) {
      meta.textContent = `${img.naturalWidth} × ${img.naturalHeight}`;
      meta.hidden = false;
    }
  });
  overlay.addEventListener('click', (event) => {
    event.stopPropagation();
    if (event.target === overlay) closeChargingLightbox();
  });
  closeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    closeChargingLightbox();
  });
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeChargingLightbox();
    }
  };
  window.addEventListener('keydown', onKeyDown, true);
  activeLightbox = { overlay, onKeyDown, trigger };
  document.body.append(overlay);
  closeBtn.focus();
}

function setExpandButtonState(textWrap, button, expanded) {
  textWrap.dataset.expanded = String(expanded);
  button.setAttribute('aria-expanded', String(expanded));
  button.innerHTML = expanded
    ? `<span>收起</span>${ICONS.chevron}`
    : `<span>展开全文</span>${ICONS.chevron}`;
}

function updateExpandState(panel) {
  if (!panel.isConnected || panel.dataset.state !== 'ready') return;
  const textWrap = panel.querySelector('.bili-plus-charging__text-wrap');
  const textEl = panel.querySelector('.bili-plus-charging__text');
  const expandBtn = panel.querySelector('.bili-plus-charging__expand');
  if (panel.dataset.context !== 'feed') {
    textWrap.dataset.collapsible = 'false';
    textWrap.dataset.expanded = 'true';
    expandBtn.hidden = true;
    return;
  }
  textWrap.dataset.collapsible = 'false';
  textWrap.dataset.expanded = 'true';
  const overflowing = textEl.scrollHeight > feedCollapseThreshold;
  textWrap.dataset.collapsible = overflowing ? 'true' : 'false';
  expandBtn.hidden = !overflowing;
  setExpandButtonState(textWrap, expandBtn, !overflowing);
}

function createChargingPanel(oid, context = 'feed') {
  const panel = document.createElement('section');
  panel.className = 'bili-plus-charging';
  panel.setAttribute(chargingAttribute, oid);
  panel.dataset.state = 'loading';
  panel.dataset.context = context;
  panel.innerHTML = `
    <div class="bili-plus-charging__head">
      <span class="bili-plus-charging__badge">${ICONS.bolt}<span>充电专属</span></span>
      <span class="bili-plus-charging__status" role="status">正在获取实际内容…</span>
      <button type="button" class="bili-plus-charging__retry" hidden>${ICONS.retry}<span>重试</span></button>
    </div>
    <div class="bili-plus-charging__body">
      <div class="bili-plus-charging__skeleton" aria-hidden="true">
        <span class="bili-plus-charging__skeleton-line"></span>
        <span class="bili-plus-charging__skeleton-line"></span>
        <span class="bili-plus-charging__skeleton-line"></span>
      </div>
      <div class="bili-plus-charging__text-wrap" data-collapsible="false" data-expanded="true">
        <div class="bili-plus-charging__text"></div>
        <button type="button" class="bili-plus-charging__expand" aria-expanded="true" hidden><span>展开全文</span>${ICONS.chevron}</button>
      </div>
      <a class="bili-plus-charging__media" target="_blank" rel="noopener noreferrer" hidden>
        <img class="bili-plus-charging__image" alt="充电专属动态图片" loading="lazy" referrerpolicy="no-referrer">
        <span class="bili-plus-charging__media-hint" aria-hidden="true">${ICONS.zoom}<span>查看大图</span></span>
      </a>
    </div>
    <div class="bili-plus-charging__footer" hidden>
      <a class="bili-plus-charging__link" target="_blank" rel="noopener noreferrer" hidden>
        ${ICONS.external}<span class="bili-plus-charging__link-label">打开分享链接</span><span class="bili-plus-charging__link-url"></span>
      </a>
    </div>
  `;

  panel.addEventListener('click', (event) => {
    event.stopPropagation();
  });

  const retryBtn = panel.querySelector('.bili-plus-charging__retry');
  const textWrap = panel.querySelector('.bili-plus-charging__text-wrap');
  const expandBtn = panel.querySelector('.bili-plus-charging__expand');
  const media = panel.querySelector('.bili-plus-charging__media');
  const image = panel.querySelector('.bili-plus-charging__image');

  retryBtn.addEventListener('click', () => {
    void loadChargingContent(panel, oid, true);
  });

  expandBtn.addEventListener('click', () => {
    const expanded = textWrap.dataset.expanded !== 'true';
    setExpandButtonState(textWrap, expandBtn, expanded);
  });

  media.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const src = media.getAttribute('href');
    if (!src) return;
    event.preventDefault();
    openChargingLightbox(src, media);
  });

  image.addEventListener('error', () => {
    media.hidden = true;
  });
  return panel;
}

function setChargingState(panel, state, message = '') {
  panel.dataset.state = state;
  const status = panel.querySelector('.bili-plus-charging__status');
  status.textContent = message;
  status.hidden = !message;
  panel.querySelector('.bili-plus-charging__retry').hidden = state !== 'error';
}

async function loadChargingContent(panel, oid, force = false) {
  if (!force && panel.dataset.state !== 'error') return;
  const seq = (Number(panel.dataset.seq) || 0) + 1;
  panel.dataset.seq = String(seq);

  const media = panel.querySelector('.bili-plus-charging__media');
  const image = panel.querySelector('.bili-plus-charging__image');
  const anchor = panel.querySelector('.bili-plus-charging__link');
  const footer = panel.querySelector('.bili-plus-charging__footer');
  const textWrap = panel.querySelector('.bili-plus-charging__text-wrap');
  const expandBtn = panel.querySelector('.bili-plus-charging__expand');

  media.hidden = true;
  anchor.hidden = true;
  footer.hidden = true;
  expandBtn.hidden = true;
  textWrap.dataset.collapsible = 'false';
  textWrap.dataset.expanded = 'true';
  setChargingState(panel, 'loading', '正在获取实际内容…');

  try {
    const data = await request('dynamic.chargingContent', { oid });
    if (!panel.isConnected || panel.dataset.seq !== String(seq)) return;
    const { text, link } = cleanShareContent(data?.content);
    if (!text) throw new Error('该动态没有可获取的文字内容。');
    panel.querySelector('.bili-plus-charging__text').textContent = text;
    if (typeof data?.image === 'string' && data.image) {
      image.src = data.image;
      media.href = data.image;
      media.hidden = false;
    } else {
      media.hidden = true;
      image.removeAttribute('src');
      media.removeAttribute('href');
    }
    if (link) {
      anchor.href = link;
      anchor.querySelector('.bili-plus-charging__link-url').textContent = formatShareLinkLabel(link);
      anchor.hidden = false;
      footer.hidden = false;
    } else {
      anchor.hidden = true;
      anchor.removeAttribute('href');
      footer.hidden = true;
    }
    setChargingState(panel, 'ready');
    window.requestAnimationFrame(() => updateExpandState(panel));
  } catch (error) {
    if (!panel.isConnected || panel.dataset.seq !== String(seq)) return;
    setChargingState(panel, 'error', error?.message || '获取实际内容失败');
  }
}

function clearCharging(card) {
  const entry = chargingCards.get(card);
  if (!entry) return;
  entry.panel.remove();
  chargingCards.delete(card);
}

const chargingCards = new Map();

function updateCharging(card, body) {
  if (!chargingContentEnabled) return;
  const mask = body.querySelector(chargingSelector);
  if (!mask || !isChargingBlockText(mask.textContent || '')) {
    clearCharging(card);
    return;
  }
  const oid = readId(card, body) || findChargingId(card);
  if (!oid) {
    clearCharging(card);
    return;
  }
  const entry = chargingCards.get(card);
  if (entry?.oid === oid && entry.mask === mask && mask.nextElementSibling === entry.panel) return;
  clearCharging(card);
  const panel = createChargingPanel(oid, 'feed');
  mask.after(panel);
  chargingCards.set(card, { oid, mask, panel });
  void loadChargingContent(panel, oid, true);
}

function detailOid() {
  const { hostname, pathname } = location;
  const opus = pathname.match(/^\/opus\/([1-9]\d*)/u)?.[1];
  if (hostname === 'www.bilibili.com' && opus) return opus;
  const h5 = pathname.match(/^\/h5\/dynamic\/detail\/([1-9]\d*)/u)?.[1];
  if (h5) return h5;
  const dynamic = pathname.match(/^\/([1-9]\d*)\/?$/u)?.[1];
  if (hostname === 't.bilibili.com' && dynamic) return dynamic;
  return null;
}

function watchDetail() {
  if (!detailOid()) return;
  let queued = false;

  function refresh() {
    queued = false;
    const oid = detailOid();
    if (!oid) return;
    const mask = document.querySelector(chargingSelector);
    if (!mask || !isChargingBlockText(mask.textContent || '')) return;
    const existing = mask.nextElementSibling?.getAttribute(chargingAttribute);
    if (existing === oid) return;
    document.querySelectorAll(`[${chargingAttribute}]`).forEach((panel) => panel.remove());
    const panel = createChargingPanel(oid, 'detail');
    mask.after(panel);
    void loadChargingContent(panel, oid, true);
  }

  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(refresh);
  }

  const observer = new MutationObserver((records) => {
    const relevant = records.some((record) => {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (isOwnUiNode(target)) return false;
      const nodes = [...record.addedNodes, ...record.removedNodes];
      return nodes.some((node) => !isOwnUiNode(node));
    });
    if (relevant) schedule();
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.navigation?.addEventListener('currententrychange', schedule);
  window.addEventListener('popstate', schedule);
  refresh();
}

function watchLists() {
  const expandedIds = new Set();
  const mounted = new Map();
  const pending = new Set();
  let activeList = null;
  let queued = false;
  let nextBodyId = 0;

  function clearCard(card) {
    const item = mounted.get(card);
    if (!item) return;
    item.button.remove();
    item.body.removeAttribute(collapsedAttribute);
    if (item.generatedBodyId && item.body.id === item.generatedBodyId) item.body.removeAttribute('id');
    mounted.delete(card);
  }

  function updateCard(card) {
    const body = card.isConnected && card.querySelector(bodySelector);
    if (!body) {
      clearCharging(card);
      clearCard(card);
      return;
    }
    if (chargingContentEnabled) updateCharging(card, body);
    if (!lotteryResultEnabled) return;
    const text = currentText(body);
    if (!isLotteryResult(text)) {
      clearCard(card);
      return;
    }
    const id = readId(card, body);
    const signature = text.replace(/\s+/gu, '');
    const previous = mounted.get(card);
    const sameCard = previous?.id === id && previous.body === body && (id || previous.signature === signature);
    if (sameCard && previous.button.nextElementSibling === body) return;
    const expanded = id ? expandedIds.has(id) : Boolean(sameCard && previous.expanded);
    clearCard(card);

    const generatedBodyId = body.id ? null : `bili-plus-lottery-body-${++nextBodyId}`;
    if (generatedBodyId) body.id = generatedBodyId;
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute(toggleAttribute, '');
    button.setAttribute('aria-controls', body.id);
    const item = { id, body, button, generatedBodyId, signature };
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!id) {
        setExpanded(item, !item.expanded);
        return;
      }
      if (item.expanded) expandedIds.delete(id);
      else expandedIds.add(id);
      for (const candidate of mounted.values()) {
        if (candidate.id === id) setExpanded(candidate, expandedIds.has(id));
      }
    });
    mounted.set(card, item);
    body.before(button);
    setExpanded(item, expanded);
  }

  function flush() {
    queued = false;
    const list = currentList();
    if (list !== activeList) {
      mounted.forEach((_, card) => clearCard(card));
      chargingCards.forEach((_, card) => clearCharging(card));
      expandedIds.clear();
      activeList = list;
      if (list) document.querySelectorAll(cardSelector).forEach((card) => pending.add(card));
    }
    if (list) pending.forEach(updateCard);
    pending.clear();
  }

  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(flush);
  }

  function queueSubtree(node) {
    if (!(node instanceof Element) || isOwnUiNode(node)) return;
    if (node.matches(cardSelector)) pending.add(node);
    node.querySelectorAll(cardSelector).forEach((card) => pending.add(card));
  }

  const observer = new MutationObserver((records) => {
    const list = currentList();
    if (list && list === activeList) {
      for (const record of records) {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        if (isOwnUiNode(target)) continue;
        const card = target?.closest(cardSelector);
        if (card) pending.add(card);
        record.addedNodes.forEach(queueSubtree);
        record.removedNodes.forEach(queueSubtree);
      }
    }
    if (pending.size || list !== activeList) schedule();
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['data-did', 'data-module', 'data-orig'],
  });
  window.navigation?.addEventListener('currententrychange', schedule);
  window.addEventListener('popstate', schedule);
  flush();
  return observer;
}

if (chrome.runtime?.onMessage?.addListener) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || message?.channel !== CHANNEL) return false;
    if (message.type !== 'popup.detectTab') return false;
    sendResponse({ ok: true, data: { tab: 'dynamic' } });
    return false;
  });
}

void getSettings().then((settings) => {
  lotteryResultEnabled = Boolean(settings.lotteryResultEnabled);
  chargingContentEnabled = Boolean(settings.chargingContentEnabled);
  if (lotteryResultEnabled || chargingContentEnabled) watchLists();
  if (chargingContentEnabled) watchDetail();
}).catch((error) => {
  logger.warn('设置加载失败', error);
});
