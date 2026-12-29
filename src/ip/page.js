import { extractCommentIp, extractUidFromSpaceUrl, formatIpLocation } from './format.js';

const COMMENT_ELEMENT = 'bili-comment-action-buttons-renderer';
const PROFILE_ELEMENT = 'bili-user-profile';
const CONFIG_EVENT = 'bili-plus:ip-config';
const READY_EVENT = 'bili-plus:ip-page-ready';
const READ_OPUS_EVENT = 'bili-plus:read-opus-article';
const READ_VIDEO_EVENT = 'bili-plus:read-video-id';
const PROFILE_VISIBLE_EVENT = 'bili-plus:profile-card-visible';
const PROFILE_CHECK_EVENT = 'bili-plus:profile-card-check';
const PROFILE_IP_EVENT = 'bili-plus:profile-card-ip';
const PROFILE_CLEAR_EVENT = 'bili-plus:profile-card-clear';

const PIN_SVG = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true" style="flex:none;display:block;opacity:.82"><path d="M8 1.75C5.38 1.75 3.25 3.82 3.25 6.4C3.25 9.85 8 14.25 8 14.25C8 14.25 12.75 9.85 12.75 6.4C12.75 3.82 10.62 1.75 8 1.75Z" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/><circle cx="8" cy="6.4" r="1.65" stroke="currentColor" stroke-width="1.35"/></svg>';

const config = {
  commentIpEnabled: false,
  hoverCardIpEnabled: false,
};

const trackedCommentRefs = new Set();
const seenCommentElements = new WeakSet();
const trackedProfileRefs = new Set();
const seenProfileElements = new WeakSet();
const profileIpCache = new Map();
const patchedConstructors = new WeakSet();

function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function trackRef(element, refSet, seenSet) {
  if (!element || seenSet.has(element)) return;
  seenSet.add(element);
  refSet.add(new WeakRef(element));
}

function forEachTracked(refSet, callback) {
  for (const ref of refSet) {
    const element = ref.deref();
    if (!element) {
      refSet.delete(ref);
      continue;
    }
    try {
      callback(element);
    } catch {
      // 忽略单个组件已被销毁或状态异常的情况。
    }
  }
}

function syncCommentIpStyle(pubdate, node) {
  const parent = pubdate.parentElement;
  const parentGap = parent ? parseFloat(getComputedStyle(parent).columnGap) || 0 : 0;
  const pubMarginRight = parseFloat(getComputedStyle(pubdate).marginRight) || 0;

  node.style.whiteSpace = 'nowrap';
  node.style.flexShrink = '0';
  node.style.color = 'inherit';
  node.style.fontSize = 'inherit';
  node.style.lineHeight = 'inherit';

  if (parentGap === 0 && pubMarginRight > 0) {
    node.style.marginRight = `${pubMarginRight}px`;
    if (pubMarginRight >= 16) {
      node.style.marginLeft = `${-Math.min(8, Math.floor(pubMarginRight / 2))}px`;
    }
  } else {
    node.style.marginRight = '';
    node.style.marginLeft = '';
  }
}

function renderCommentButtonIp(element) {
  const root = element?.shadowRoot;
  if (!root) return;
  const pubdate = root.querySelector('#pubdate');
  if (!pubdate) return;

  let node = root.querySelector('[data-bili-plus-ip="comment"]');
  if (!config.commentIpEnabled) {
    node?.remove();
    return;
  }

  const location = extractCommentIp(element.data);
  if (!location) {
    node?.remove();
    return;
  }

  if (!node) {
    node = document.createElement('div');
    node.className = 'bili-plus-comment-ip';
    node.setAttribute('data-bili-plus-ip', 'comment');
    syncCommentIpStyle(pubdate, node);
    pubdate.insertAdjacentElement('afterend', node);
  }
  if (node.textContent !== location) {
    node.textContent = location;
  }
}

function scanExistingCommentButtons(root = document) {
  const queue = [root];
  while (queue.length) {
    const current = queue.pop();
    if (!current?.querySelectorAll) continue;
    for (const host of current.querySelectorAll('*')) {
      if (host.localName === COMMENT_ELEMENT) {
        trackRef(host, trackedCommentRefs, seenCommentElements);
        renderCommentButtonIp(host);
      }
      if (host.shadowRoot) queue.push(host.shadowRoot);
    }
  }
}

function patchCommentConstructor(ctor) {
  if (typeof ctor !== 'function' || patchedConstructors.has(ctor)) return ctor;
  const originalUpdate = ctor.prototype?.update;
  if (typeof originalUpdate !== 'function') return ctor;
  patchedConstructors.add(ctor);

  ctor.prototype.update = new Proxy(originalUpdate, {
    apply(target, thisArg, args) {
      const result = Reflect.apply(target, thisArg, args);
      try {
        trackRef(thisArg, trackedCommentRefs, seenCommentElements);
        renderCommentButtonIp(thisArg);
      } catch {
        // 避免影响原生评论渲染。
      }
      return result;
    },
  });
  return ctor;
}

function readProfileMid(element) {
  const candidates = [
    element?.data?.mid,
    element?.data?.card?.mid,
    element?.__data?.mid,
    element?.__data?.card?.mid,
    element?.getAttribute?.('mid'),
    element?.dataset?.mid,
  ];
  for (const value of candidates) {
    const text = value != null ? String(value) : '';
    if (/^[1-9]\d{0,19}$/.test(text)) return text;
  }
  const root = element?.shadowRoot || element;
  const link = root?.querySelector?.('a[href*="space.bilibili.com/"]');
  return link ? extractUidFromSpaceUrl(link.getAttribute('href') || '') : null;
}

function isProfileVisible(element) {
  if (!element?.isConnected) return false;
  const style = getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function renderProfileIp(element, mid, location) {
  const root = element?.shadowRoot;
  if (!root) return;
  const existing = root.querySelector('[data-bili-plus-ip="card"]');

  if (!config.hoverCardIpEnabled || !mid || !location) {
    existing?.remove();
    return;
  }
  if (element.dataset.biliPlusCardMid !== mid) return;

  const anchor = root.querySelector('.bili-user-profile-view__info__stats')
    || root.querySelector('#stats')
    || root.querySelector('.bili-user-profile-view__info__header')
    || root.querySelector('#content')
    || root.querySelector('.bili-user-profile-view__info');
  if (!anchor) return;

  let node = existing;
  if (!node) {
    node = document.createElement('div');
    node.className = 'bili-plus-card-ip';
    node.setAttribute('data-bili-plus-ip', 'card');
    node.style.cssText = 'display:inline-flex;align-items:center;gap:4px;margin-top:6px;color:var(--text3,#9499a0);font-size:12px;line-height:16px;white-space:nowrap;';
    node.innerHTML = `${PIN_SVG}<span class="bili-plus-card-ip__text"></span>`;
    if (anchor.matches('.bili-user-profile-view__info__stats, #stats, .bili-user-profile-view__info__header')) {
      anchor.insertAdjacentElement('afterend', node);
    } else {
      anchor.append(node);
    }
  }
  const textNode = node.querySelector('.bili-plus-card-ip__text');
  if (textNode && textNode.textContent !== location) {
    textNode.textContent = location;
  }
}

function notifyProfileCard(element) {
  const mid = readProfileMid(element);
  const previousMid = element.dataset.biliPlusCardMid || '';
  if (previousMid !== (mid || '')) {
    element.dataset.biliPlusCardMid = mid || '';
    element.shadowRoot?.querySelector('[data-bili-plus-ip="card"]')?.remove();
  }
  if (!config.hoverCardIpEnabled || !mid) return;

  const cached = profileIpCache.get(mid);
  if (cached) {
    renderProfileIp(element, mid, cached);
    return;
  }
  if (isProfileVisible(element)) {
    document.dispatchEvent(new CustomEvent(PROFILE_VISIBLE_EVENT, { detail: { mid } }));
  }
}

function patchProfileConstructor(ctor) {
  if (typeof ctor !== 'function' || patchedConstructors.has(ctor)) return ctor;
  const originalUpdate = ctor.prototype?.update;
  if (typeof originalUpdate !== 'function') return ctor;
  patchedConstructors.add(ctor);

  ctor.prototype.update = new Proxy(originalUpdate, {
    apply(target, thisArg, args) {
      const result = Reflect.apply(target, thisArg, args);
      try {
        trackRef(thisArg, trackedProfileRefs, seenProfileElements);
        notifyProfileCard(thisArg);
      } catch {
        // 避免影响原生名片渲染。
      }
      return result;
    },
  });
  return ctor;
}

function hookCustomElements() {
  if (!window.customElements) return;

  const existingComment = customElements.get(COMMENT_ELEMENT);
  if (existingComment) patchCommentConstructor(existingComment);

  const existingProfile = customElements.get(PROFILE_ELEMENT);
  if (existingProfile) patchProfileConstructor(existingProfile);

  const originalDefine = customElements.define;
  customElements.define = new Proxy(originalDefine, {
    apply(target, thisArg, args) {
      const [name, ctor, ...rest] = args;
      if (name === COMMENT_ELEMENT) {
        return Reflect.apply(target, thisArg, [name, patchCommentConstructor(ctor), ...rest]);
      }
      if (name === PROFILE_ELEMENT) {
        return Reflect.apply(target, thisArg, [name, patchProfileConstructor(ctor), ...rest]);
      }
      return Reflect.apply(target, thisArg, args);
    },
  });
}

function patchLegacyBbComment(bbComment) {
  if (!bbComment?.prototype || patchedConstructors.has(bbComment)) return;
  const { _createListCon, _createSubReplyItem } = bbComment.prototype;
  if (typeof _createListCon !== 'function' && typeof _createSubReplyItem !== 'function') return;
  patchedConstructors.add(bbComment);

  const handler = {
    apply(target, thisArg, args) {
      const html = Reflect.apply(target, thisArg, args);
      if (!config.commentIpEnabled || typeof html !== 'string') return html;
      const location = extractCommentIp(args[0]);
      if (!location) return html;
      const safe = escapeHtml(location);
      if (html.includes('<span class="reply-time">')) {
        return html.replace(
          /<span class="reply-time">(.*?)<\/span>/,
          `<span class="reply-time">$1</span><span class="reply-location" data-bili-plus-ip="comment" style="margin-left:10px;color:#99a2aa;">${safe}</span>`,
        );
      }
      if (html.includes('<span class="time">')) {
        return html.replace(
          /<span class="time">(.*?)<\/span>/,
          `<span class="time">$1&nbsp;&nbsp;<span data-bili-plus-ip="comment">${safe}</span></span>`,
        );
      }
      return html;
    },
  };

  if (typeof _createListCon === 'function') {
    bbComment.prototype._createListCon = new Proxy(_createListCon, handler);
  }
  if (typeof _createSubReplyItem === 'function') {
    bbComment.prototype._createSubReplyItem = new Proxy(_createSubReplyItem, handler);
  }
}

function hookLegacyBbComment() {
  if (window.bbComment) {
    patchLegacyBbComment(window.bbComment);
    return;
  }
  let value;
  try {
    Object.defineProperty(window, 'bbComment', {
      configurable: true,
      get: () => value,
      set: (next) => {
        value = next;
        patchLegacyBbComment(next);
      },
    });
  } catch {
    // 某些页面可能已定义不可配置的 bbComment。
  }
}

document.addEventListener(CONFIG_EVENT, (event) => {
  const detail = event?.detail || {};
  const commentChanged = typeof detail.commentIpEnabled === 'boolean'
    && detail.commentIpEnabled !== config.commentIpEnabled;
  const cardChanged = typeof detail.hoverCardIpEnabled === 'boolean'
    && detail.hoverCardIpEnabled !== config.hoverCardIpEnabled;

  if (typeof detail.commentIpEnabled === 'boolean') config.commentIpEnabled = detail.commentIpEnabled;
  if (typeof detail.hoverCardIpEnabled === 'boolean') config.hoverCardIpEnabled = detail.hoverCardIpEnabled;

  if (commentChanged) {
    forEachTracked(trackedCommentRefs, renderCommentButtonIp);
    if (config.commentIpEnabled && document.body) {
      scanExistingCommentButtons(document.body);
    }
  }
  if (cardChanged) {
    forEachTracked(trackedProfileRefs, (el) => {
      if (!config.hoverCardIpEnabled) {
        el.shadowRoot?.querySelector('[data-bili-plus-ip="card"]')?.remove();
      } else {
        notifyProfileCard(el);
      }
    });
  }
});

document.addEventListener(PROFILE_IP_EVENT, (event) => {
  const mid = typeof event?.detail?.mid === 'string' ? event.detail.mid : '';
  const location = formatIpLocation(event?.detail?.location);
  if (!mid || !location) return;
  profileIpCache.set(mid, location);
  if (profileIpCache.size > 200) {
    profileIpCache.delete(profileIpCache.keys().next().value);
  }
  forEachTracked(trackedProfileRefs, (el) => {
    if (el.dataset.biliPlusCardMid === mid) {
      renderProfileIp(el, mid, location);
    }
  });
});

document.addEventListener(PROFILE_CHECK_EVENT, (event) => {
  const mid = typeof event?.detail?.mid === 'string' ? event.detail.mid : '';
  let visible = false;
  if (mid) {
    forEachTracked(trackedProfileRefs, (el) => {
      if (el.dataset.biliPlusCardMid === mid && isProfileVisible(el)) visible = true;
    });
  }
  if (visible) {
    document.documentElement.setAttribute('data-bili-plus-card-visible', mid);
  } else {
    document.documentElement.removeAttribute('data-bili-plus-card-visible');
  }
});

document.addEventListener(PROFILE_CLEAR_EVENT, () => {
  profileIpCache.clear();
  forEachTracked(trackedProfileRefs, (el) => {
    el.shadowRoot?.querySelector('[data-bili-plus-ip="card"]')?.remove();
  });
});

document.addEventListener(READ_OPUS_EVENT, () => {
  const basic = window.__INITIAL_STATE__?.detail?.basic;
  const rid = basic?.rid_str != null ? String(basic.rid_str) : '';
  if (basic?.article_type === 0 && /^[1-9]\d{0,19}$/.test(rid)) {
    document.documentElement.setAttribute('data-bili-plus-opus-cv', rid);
  } else {
    document.documentElement.removeAttribute('data-bili-plus-opus-cv');
  }
});

document.addEventListener(READ_VIDEO_EVENT, () => {
  const state = window.__INITIAL_STATE__;
  const bvid = state?.bvid || state?.videoData?.bvid || '';
  const aid = state?.aid || state?.videoData?.aid || '';
  if (typeof bvid === 'string' && /^BV[0-9A-Za-z]+$/.test(bvid)) {
    document.documentElement.setAttribute('data-bili-plus-video-bvid', bvid);
  } else {
    document.documentElement.removeAttribute('data-bili-plus-video-bvid');
  }
  if (/^[1-9]\d{0,19}$/.test(String(aid))) {
    document.documentElement.setAttribute('data-bili-plus-video-aid', String(aid));
  } else {
    document.documentElement.removeAttribute('data-bili-plus-video-aid');
  }
});

hookCustomElements();
hookLegacyBbComment();
document.documentElement?.setAttribute('data-bili-plus-ip-page', '1');
document.dispatchEvent(new Event(READY_EVENT));
