import { CHANNEL, getSettings } from '../shared/client.js';
import { createLogger } from '../shared/logger.js';
import { isLotteryResult } from './match.js';
import './dynamic.css';

const logger = createLogger('动态');

const cardSelector = '.bili-dyn-list__item';
const bodySelector = ':scope > .bili-dyn-item > .bili-dyn-item__main > .bili-dyn-item__body';
const collapsedAttribute = 'data-bili-plus-lottery-collapsed';
const toggleAttribute = 'data-bili-plus-lottery-toggle';
const pageIdAttribute = 'data-bili-plus-dynamic-id';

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
      clearCard(card);
      return;
    }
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
    if (!(node instanceof Element)) return;
    if (node.matches(cardSelector)) pending.add(node);
    node.querySelectorAll(cardSelector).forEach((card) => pending.add(card));
  }

  const observer = new MutationObserver((records) => {
    const list = currentList();
    if (list && list === activeList) {
      for (const record of records) {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        if (target?.closest(`[${toggleAttribute}]`)) continue;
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
}

if (chrome.runtime?.onMessage?.addListener) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || message?.channel !== CHANNEL) return false;
    if (message.type !== 'popup.detectTab') return false;
    sendResponse({ ok: true, data: { tab: 'dynamic' } });
    return false;
  });
}

void getSettings().then(({ lotteryResultEnabled }) => {
  if (lotteryResultEnabled) watchLists();
}).catch((error) => {
  logger.warn('设置加载失败', error);
});
