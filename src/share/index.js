import QRCode from 'qrcode';
import { CHANNEL, getSettings, request } from '../shared/client.js';
import { createLogger } from '../shared/logger.js';
import { shareStyles } from './styles.js';
import { getVideoId, readVideoInfo } from './video-info.js';
import {
  getAuth, getFollowings, getRecentContacts, getUserCards, readCookie, requestTvLogin, sendText,
} from './web-api.js';

const MAX_SELECTED = 10;
const RECENT_WINDOW = 7 * 24 * 60 * 60 * 1000;
const AUTO_CLOSE_DELAY = 2000;
const AUTO_CLOSE_NOTICE_DELAY = 2800;
const PANEL_SELECTOR = '.video-share-dropdown';
const ENTRY_SELECTOR = '[data-bili-plus-whisper]';
const POPUP_TYPES = new Set(['share.popupStatus', 'share.popupSetMode', 'share.popupBind']);
const settings = getSettings();
const logger = createLogger('私信分享');
let activeModal;

const sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay));

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text) element.textContent = text;
  if (tag === 'button') element.type = 'button';
  return element;
}

function pageToast(text) {
  const toast = createElement('div', '', text);
  toast.setAttribute('role', 'status');
  toast.style.cssText = 'position:fixed;top:36px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#222;color:#fff;padding:10px 18px;border-radius:8px;font-size:14px;pointer-events:none;';
  document.body.append(toast);
  setTimeout(() => toast.remove(), 2200);
}

function ensureCurrent(modal) {
  return activeModal === modal && modal.url === location.href && getAuth()?.uid === modal.uid;
}

function showToast(modal, text, duration = 3000) {
  if (!ensureCurrent(modal)) return;
  modal.toast?.remove();
  modal.toast = createElement('div', 'toast', text);
  modal.toast.setAttribute('role', 'status');
  modal.dialog.append(modal.toast);
  const toast = modal.toast;
  setTimeout(() => toast.remove(), duration);
}

function cancelAutoClose(modal) {
  clearTimeout(modal.autoCloseTimer);
  modal.autoCloseTimer = null;
}

function closeModal(modal = activeModal) {
  if (!modal || activeModal !== modal) return;
  activeModal = null;
  cancelAutoClose(modal);
  clearTimeout(modal.searchTimer);
  modal.viewController?.abort();
  modal.controller.abort();
  cancelBinding(modal);
  document.body.style.overflow = modal.originalOverflow;
  modal.host.remove();
  modal.returnFocus?.focus({ preventScroll: true });
}

function renderCardControls(modal) {
  const { mode, rebind, send, message, state } = modal;
  const blocked = modal.sending || modal.modeBusy || Boolean(modal.qr);
  mode.checked = Boolean(state.cardMode || modal.qr?.enableMode);
  mode.disabled = blocked || modal.loading;
  rebind.hidden = !state.bound;
  rebind.disabled = blocked;
  message.disabled = modal.sending;
  send.disabled = blocked || modal.loading || !modal.selected.size;
  if (!modal.sending) send.textContent = modal.selected.size ? `发送 (${modal.selected.size})` : '发送';
}

function createModal(uid, bindingOnly) {
  const host = createElement('div', '');
  host.id = 'bili-plus-whisper-dialog';
  const root = host.attachShadow({ mode: 'closed' });
  const style = createElement('style', '', shareStyles);
  const overlay = createElement('div', 'overlay');
  overlay.toggleAttribute('data-binding-only', bindingOnly);
  overlay.innerHTML = `
    <section class="popup" role="dialog" aria-modal="true" aria-labelledby="bws-title">
      <header class="header">
        <button type="button" class="header-back" id="bws-back">← 返回</button>
        <span class="header-title" id="bws-title">${bindingOnly ? '绑定视频卡片' : '私信分享'}</span>
        <button type="button" class="header-close" id="bws-close" aria-label="关闭">×</button>
      </header>
      <div class="search-bar" id="bws-searchbar">
        <input class="search-input" id="bws-search" type="search" placeholder="搜索关注的人" aria-label="搜索关注的人">
      </div>
      <div class="user-list" id="bws-list"></div>
      <div class="footer">
        <textarea class="message-input" id="bws-message" placeholder="附言（选填）" aria-label="附言（选填）" rows="1"></textarea>
        <button type="button" class="send-btn" id="bws-send" disabled>发送</button>
        <div class="card-bar">
          <label class="card-mode-label"><input type="checkbox" id="bws-cardmode"> 视频卡片模式</label>
          <button type="button" class="card-set-btn" id="bws-rebind" hidden>重新扫码绑定</button>
        </div>
        <div class="card-settings" id="bws-binding">
          <div class="hint" id="bws-bind-hint" role="status"></div>
          <div class="qr-box" id="bws-qr"></div>
          <div class="row"><button type="button" class="ok-btn" id="bws-bind-back">返回</button></div>
        </div>
      </div>
    </section>`;
  root.append(style, overlay);
  const get = (id) => root.getElementById(id);
  const modal = {
    uid, url: location.href, bindingOnly, host, dialog: overlay.firstElementChild,
    list: get('bws-list'), back: get('bws-back'), searchbar: get('bws-searchbar'), search: get('bws-search'),
    message: get('bws-message'), send: get('bws-send'), mode: get('bws-cardmode'), rebind: get('bws-rebind'),
    binding: get('bws-binding'), hint: get('bws-bind-hint'), qrBox: get('bws-qr'),
    state: { recentSends: [], combo: null, cardMode: false, bound: false },
    selected: new Map(), processed: new Map(), rows: [], cards: {},
    controller: new AbortController(),
    originalOverflow: document.body.style.overflow, returnFocus: document.activeElement,
  };
  const closeButton = get('bws-close');
  closeButton.onclick = () => closeModal(modal);
  overlay.onclick = (event) => { if (event.target === overlay) closeModal(modal); };
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeModal(modal);
    }
    if (event.key !== 'Tab') return;
    const controls = [...root.querySelectorAll('button, input, textarea')]
      .filter((element) => !element.disabled && element.getClientRects().length);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && root.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && root.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  });
  modal.back.onclick = () => {
    cancelAutoClose(modal);
    void showRecent(modal);
  };
  modal.send.onclick = () => void handleSend(modal);
  modal.rebind.onclick = () => {
    cancelAutoClose(modal);
    startBinding(modal, false);
  };
  modal.mode.onchange = () => {
    cancelAutoClose(modal);
    void changeMode(modal, modal.mode.checked);
  };
  get('bws-bind-back').onclick = () => {
    if (modal.bindingOnly) closeModal(modal);
    else cancelBinding(modal);
  };
  modal.search.oninput = () => {
    cancelAutoClose(modal);
    clearTimeout(modal.searchTimer);
    modal.viewController?.abort();
    modal.searchTimer = setTimeout(() => {
      if (ensureCurrent(modal) && modal.view === 'following') {
        void showFollowing(modal, modal.search.value.trim());
      }
    }, 300);
  };
  modal.list.onscroll = () => {
    const list = modal.list;
    if (modal.view === 'following' && list.scrollTop + list.clientHeight >= list.scrollHeight - 50) {
      void loadFollowings(modal);
    }
  };
  modal.message.oninput = () => {
    cancelAutoClose(modal);
    modal.message.style.height = 'auto';
    modal.message.style.height = `${Math.min(modal.message.scrollHeight, 80)}px`;
  };
  activeModal = modal;
  document.body.style.overflow = 'hidden';
  document.body.append(host);
  closeButton.focus();
  return modal;
}

function normalizeUser(user) {
  return { ...user, mid: String(user.mid) };
}

function distinctUsers(users) {
  return [...new Map(users.map((user) => [user.mid, user])).values()];
}

function avatarImage(user, className, size) {
  const image = createElement('img', className);
  image.alt = '';
  image.loading = 'lazy';
  if (typeof user.face === 'string' && /^(?:https?:)?\/\//i.test(user.face)) {
    const face = user.face.replace(/^(?:http:)?\/\//i, 'https://');
    image.src = `${face}@${size}w_${size}h_1c_1s.webp`;
  }
  return image;
}

function statusBadge(status) {
  const badge = createElement('span', `user-status ${status}`);
  if (status === 'sent') {
    badge.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.5L6.5 11.5L12.5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    badge.append('已发送');
  } else {
    badge.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.6"/><path d="M8 5v3.5M8 10.8v.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
    badge.append('待确认');
  }
  return badge;
}

function renderUser(modal, users, recentSend, isCombo = false) {
  const item = createElement('button', isCombo ? 'user-item combo-item' : 'user-item');
  const eligible = users.filter((user) => !modal.processed.has(user.mid));
  const processedStatus = eligible.length === 0 && users.length > 0
    ? (users.some((user) => modal.processed.get(user.mid) === 'uncertain') ? 'uncertain' : 'sent')
    : '';
  const selected = eligible.length > 0 && eligible.every((user) => modal.selected.has(user.mid));
  item.dataset.mids = eligible.map((user) => user.mid).join(',');
  if (processedStatus) item.dataset.status = processedStatus;
  item.classList.toggle('selected', selected);
  item.setAttribute('aria-pressed', String(selected));
  item.setAttribute('aria-disabled', String(eligible.length === 0));

  const updatedUsers = users.map((user) => ({ ...user, ...modal.cards[user.mid] }));
  if (isCombo) {
    const shown = updatedUsers.slice(0, 4);
    const avatars = createElement('div', `combo-avatar g${shown.length}`);
    avatars.append(...shown.map((user) => avatarImage(user, '', 24)));
    item.append(avatars);
  } else {
    item.append(avatarImage(updatedUsers[0], 'user-avatar', 48));
  }
  const name = createElement('span', 'user-name');
  name.append(createElement('span', 'user-name-text', updatedUsers.map((user) => user.name).join('、')));
  if (recentSend && Date.now() - recentSend.lastSentAt <= RECENT_WINDOW) {
    name.append(createElement('span', 'recent-tag', '最近转发过'));
  }
  item.append(name, processedStatus ? statusBadge(processedStatus) : createElement('span', 'user-check'));
  item.onclick = () => {
    if (modal.sending || !eligible.length) return;
    cancelAutoClose(modal);
    const unselected = eligible.filter((user) => !modal.selected.has(user.mid));
    if (modal.selected.size + unselected.length > MAX_SELECTED) {
      showToast(modal, '最多同时分享给 10 人');
      return;
    }
    if (!unselected.length) {
      for (const user of eligible) modal.selected.delete(user.mid);
    } else {
      for (const user of eligible) modal.selected.set(user.mid, user);
    }
    for (const row of modal.list.querySelectorAll('[data-mids]')) {
      const mids = row.dataset.mids;
      const checked = mids.length > 0 && mids.split(',').every((mid) => modal.selected.has(mid));
      row.setAttribute('aria-pressed', String(checked));
      row.classList.toggle('selected', checked);
    }
    renderCardControls(modal);
  };
  return item;
}

function renderContacts(modal) {
  const recent = (modal.state.recentSends || []).map(normalizeUser);
  const recentById = new Map(recent.map((user) => [user.mid, user]));
  const combo = modal.state.combo?.members?.map(normalizeUser) || [];
  const beforeScroll = modal.list.scrollTop;
  let users = modal.rows;
  if (modal.view === 'recent') {
    users = distinctUsers([...recent, ...modal.rows, ...modal.selected.values()]);
    users.sort((left, right) => Number(modal.selected.has(right.mid)) - Number(modal.selected.has(left.mid)));
  }
  const items = users.map((user) => renderUser(modal, [user], recentById.get(user.mid)));
  if (!users.length) {
    const text = modal.listError || (modal.view === 'recent' ? '暂无最近联系人' : '未找到匹配的关注用户');
    items.push(createElement('div', 'empty', text));
  }
  if (modal.view === 'recent') {
    if (combo.length >= 2) items.unshift(renderUser(modal, combo, null, true));
    const more = createElement('button', 'more-btn', '更多好友 ›');
    more.onclick = () => {
      cancelAutoClose(modal);
      void showFollowing(modal, '');
    };
    items.push(more);
  }
  modal.list.replaceChildren(...items);
  modal.list.scrollTop = beforeScroll;
}

function setView(modal, view) {
  modal.viewController?.abort();
  clearTimeout(modal.searchTimer);
  modal.viewController = new AbortController();
  modal.view = view;
  modal.rows = [];
  modal.listError = '';
  modal.page = 1;
  modal.hasMore = true;
  modal.pageLoading = false;
  modal.back.classList.toggle('visible', view === 'following');
  modal.searchbar.classList.toggle('visible', view === 'following');
  modal.list.replaceChildren(createElement('div', 'loading', '加载中…'));
  return modal.viewController.signal;
}

async function showRecent(modal) {
  const signal = setView(modal, 'recent');
  try {
    const contacts = await getRecentContacts(signal);
    if (!ensureCurrent(modal) || signal.aborted) return;
    modal.rows = contacts;
  } catch (error) {
    if (!ensureCurrent(modal) || signal.aborted) return;
    modal.listError = `加载最近联系人失败：${error.message}`;
  }
  renderContacts(modal);
  const users = distinctUsers([
    ...modal.rows, ...(modal.state.recentSends || []).map(normalizeUser),
    ...(modal.state.combo?.members || []).map(normalizeUser),
  ]);
  try {
    const cards = await getUserCards(users.map((user) => user.mid), signal);
    if (!ensureCurrent(modal) || signal.aborted || !Object.keys(cards).length) return;
    modal.cards = { ...modal.cards, ...cards };
    renderContacts(modal);
  } catch {
    // Cached names and avatars still work when refreshing profiles fails.
  }
}

async function showFollowing(modal, keyword) {
  setView(modal, 'following');
  modal.keyword = keyword;
  modal.search.value = keyword;
  await loadFollowings(modal);
}

async function loadFollowings(modal) {
  const signal = modal.viewController?.signal;
  if (!ensureCurrent(modal) || signal?.aborted || modal.pageLoading || !modal.hasMore) return;
  modal.pageLoading = true;
  try {
    const { list, total } = await getFollowings(modal.uid, modal.keyword, modal.page, signal);
    if (!ensureCurrent(modal) || signal.aborted) return;
    modal.rows = distinctUsers([...modal.rows, ...list]);
    modal.hasMore = list.length > 0 && modal.page * 20 < total;
    modal.page += 1;
    modal.listError = '';
    renderContacts(modal);
  } catch (error) {
    if (!ensureCurrent(modal) || signal.aborted) return;
    modal.listError = `加载关注列表失败：${error.message}`;
    renderContacts(modal);
    if (modal.rows.length) showToast(modal, modal.listError);
  } finally {
    if (!signal.aborted) modal.pageLoading = false;
  }
}

function cancelBinding(modal) {
  const flow = modal.qr;
  modal.qr = null;
  if (flow?.sessionId) {
    void request('share.qrCancel', { uid: modal.uid, sessionId: flow.sessionId }).catch(() => {});
  }
  modal.binding.classList.remove('open');
  modal.qrBox.replaceChildren();
  renderCardControls(modal);
}

function startBinding(modal, enableMode) {
  if (!ensureCurrent(modal) || modal.qr || modal.sending) return;
  const flow = { enableMode };
  modal.qr = flow;
  modal.binding.classList.add('open');
  modal.hint.textContent = '正在获取二维码…';
  renderCardControls(modal);
  void runBinding(modal, flow);
}

async function runBinding(modal, flow) {
  const active = () => ensureCurrent(modal) && modal.qr === flow;
  const { uid } = modal;
  try {
    const { sessionId, url } = await request('share.qrStart', { uid });
    if (!active()) {
      void request('share.qrCancel', { uid, sessionId }).catch(() => {});
      return;
    }
    flow.sessionId = sessionId;
    const canvas = createElement('canvas', '');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'B 站 App 扫码绑定二维码');
    await QRCode.toCanvas(canvas, url, { width: 200 });
    if (!active()) return;
    modal.qrBox.replaceChildren(canvas);
    modal.hint.textContent = flow.enableMode
      ? '用 B 站 App 扫码确认。绑定成功后开启视频卡片模式。'
      : '用 B 站 App 扫码并确认绑定。';
    while (active()) {
      await sleep(1500);
      if (!active()) return;
      const result = await request('share.qrPoll', { uid, sessionId });
      if (!active()) return;
      if (result.status === 'pending') continue;
      if (result.status !== 'bound') throw new Error(result.error || '绑定未完成，请重新扫码');
      modal.state = await request(flow.enableMode ? 'share.setCardMode' : 'share.state', {
        uid, ...(flow.enableMode ? { enabled: true } : {}),
      });
      if (!active()) return;
      cancelBinding(modal);
      if (modal.bindingOnly) {
        closeModal(modal);
        pageToast(flow.enableMode ? '已绑定并开启视频卡片模式' : '视频卡片已绑定');
      } else {
        showToast(modal, flow.enableMode ? '已绑定并开启视频卡片模式' : '视频卡片已绑定');
      }
      return;
    }
  } catch (error) {
    if (!active()) return;
    cancelBinding(modal);
    if (modal.bindingOnly) {
      modal.binding.classList.add('open');
      modal.hint.textContent = error.message;
    } else {
      showToast(modal, error.message);
    }
  }
}

async function changeMode(modal, enabled) {
  if (!ensureCurrent(modal) || modal.sending) return;
  if (enabled && !modal.state.bound) {
    startBinding(modal, true);
    return;
  }
  modal.modeBusy = true;
  renderCardControls(modal);
  try {
    modal.state = await request('share.setCardMode', { uid: modal.uid, enabled });
  } catch (error) {
    showToast(modal, error.message);
  } finally {
    modal.modeBusy = false;
    renderCardControls(modal);
  }
}

async function sendToRecipient(modal, auth, user, video, note) {
  const text = `${video.title}\n${video.url}${note ? `\n\n${note}` : ''}`;
  if (!modal.state.cardMode) return sendText(auth, user.mid, text);

  let card;
  if (video.aid) {
    try {
      card = await request('share.sendCard', {
        uid: auth.uid, receiverId: user.mid, videoInfo: video,
        buvid: readCookie('buvid3'), ticket: readCookie('bili_ticket'),
      });
    } catch {
      return { uncertain: true, error: '无法确认卡片发送结果，请查看会话' };
    }
    if (card.authError || card.uncertain) return card;
  }
  const currentAuth = getAuth();
  if (!ensureCurrent(modal) || currentAuth?.uid !== auth.uid) return card || { error: '页面或登录账号已切换' };
  if (card?.success) {
    if (!note) return card;
    const sent = await sendText(currentAuth, user.mid, note);
    return { success: true, noteFailure: !sent.success };
  }
  const result = await sendText(currentAuth, user.mid, text);
  return { ...result, fallback: result.success };
}

async function handleSend(modal) {
  const auth = getAuth();
  if (!ensureCurrent(modal) || !auth || modal.sending || !modal.selected.size || modal.qr) return;
  if (modal.state.cardMode && !modal.state.bound) {
    startBinding(modal, false);
    return;
  }
  cancelAutoClose(modal);
  const targets = [...modal.selected.values()];
  const message = modal.message.value.trim();
  modal.sending = true;
  modal.send.textContent = '发送中…';
  renderCardControls(modal);

  const results = [];
  try {
    const video = await readVideoInfo(getVideoId(), modal.state.cardMode, modal.controller.signal);
    for (const user of targets) {
      if (results.length) await sleep(200);
      const currentAuth = getAuth();
      if (!ensureCurrent(modal) || currentAuth?.uid !== auth.uid) break;
      modal.send.textContent = `发送中 (${results.length + 1}/${targets.length})…`;
      const result = await sendToRecipient(modal, currentAuth, user, video, message);
      results.push({ ...result, user });
      if (result.success) {
        modal.processed.set(user.mid, 'sent');
        modal.selected.delete(user.mid);
      } else if (result.uncertain) {
        modal.processed.set(user.mid, 'uncertain');
        modal.selected.delete(user.mid);
      }
      if (result.authError) break;
    }
    const successful = results.filter((result) => result.success);
    let historyError = false;
    if (successful.length) {
      const targets = successful.map(({ user }) => {
        const latest = modal.cards[user.mid];
        return { mid: user.mid, name: latest?.name || user.name, face: latest?.face || user.face || '' };
      });
      try {
        modal.state = await request('share.updateHistory', { uid: auth.uid, targets });
      } catch {
        historyError = true;
      }
    }
    if (!ensureCurrent(modal)) return;
    renderContacts(modal);
    if (results.some((result) => result.authError)) {
      modal.state.bound = false;
      modal.sending = false;
      startBinding(modal, false);
      showToast(modal, `已发送 ${successful.length} 人。请重新扫码后发送剩余联系人。`, 4500);
      return;
    }
    const unknown = results.filter((result) => result.uncertain);
    const failed = results.filter((result) => !result.success && !result.uncertain);
    const fallback = successful.filter((result) => result.fallback).length;
    const noteFailure = successful.filter((result) => result.noteFailure).length;
    const summary = [`已发送 ${successful.length} 人`];
    if (historyError) summary.push('最近记录保存失败');
    if (fallback) summary.push(`${fallback} 人改为文本分享`);
    if (noteFailure) summary.push(`${noteFailure} 人的附言未确认送达`);
    if (failed.length) {
      summary.push(`${failed.length} 人发送失败，可重试`);
      summary.push(...failed.map((result) => `${result.user.name}：${result.error || '发送失败'}`));
    }
    if (unknown.length) summary.push(`请在私信确认 ${unknown.map((result) => result.user.name).join('、')} 的发送结果`);
    const allSucceeded = successful.length === targets.length && !failed.length && !unknown.length;
    const hasNotice = historyError || fallback > 0 || noteFailure > 0;
    const duration = allSucceeded ? (hasNotice ? AUTO_CLOSE_NOTICE_DELAY : AUTO_CLOSE_DELAY) : 5000;
    showToast(modal, summary.join('\n'), duration);
    if (allSucceeded) {
      cancelAutoClose(modal);
      modal.autoCloseTimer = setTimeout(() => closeModal(modal), duration);
    }
  } catch (error) {
    showToast(modal, error.message);
  } finally {
    modal.sending = false;
    if (ensureCurrent(modal)) renderCardControls(modal);
  }
}

async function openShare() {
  const auth = getAuth();
  if (!auth) {
    pageToast('请先登录 B 站');
    return;
  }
  if (activeModal && ensureCurrent(activeModal)) return;
  closeModal();
  const modal = createModal(auth.uid, false);
  modal.loading = true;
  renderCardControls(modal);
  try {
    modal.state = await request('share.state', { uid: auth.uid });
  } catch (error) {
    showToast(modal, error.message);
  } finally {
    if (!ensureCurrent(modal)) return;
    modal.loading = false;
    renderCardControls(modal);
    void showRecent(modal);
  }
}

function addShareEntry(panel) {
  const list = panel.querySelector('.share-btns');
  if (!list || list.querySelector(ENTRY_SELECTOR) || !list.querySelector('.share-btn')) return;
  const entry = createElement('button', 'share-btn');
  entry.dataset.biliPlusWhisper = '';
  entry.style.cssText = 'background:transparent;border:0;padding:0;color:inherit;font:inherit;cursor:pointer;';
  entry.innerHTML = `<svg width="40" height="40" viewBox="0 0 40 40" class="share-btn-icon" aria-hidden="true">
      <circle cx="20" cy="20" r="20" fill="#00a1d6"/>
      <path d="M28 14H12c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h16c.55 0 1-.45 1-1V15c0-.55-.45-1-1-1zm0 2.5l-8 4-8-4V15l8 4 8-4v1.5z" fill="white"/>
    </svg><span class="share-btn-text">私信</span>`;
  entry.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (getVideoId()) void openShare();
  };
  list.append(entry);
}

function observeVideoPages() {
  let lastUrl = location.href;
  const refresh = () => {
    if (lastUrl !== location.href || (activeModal && !ensureCurrent(activeModal))) {
      lastUrl = location.href;
      closeModal();
    }
    if (getVideoId()) {
      document.querySelectorAll(PANEL_SELECTOR).forEach(addShareEntry);
    } else {
      document.querySelectorAll(ENTRY_SELECTOR).forEach((entry) => entry.remove());
    }
  };
  const observer = new MutationObserver((changes) => {
    if (lastUrl !== location.href) {
      refresh();
      return;
    }
    if (!getVideoId()) return;
    for (const change of changes) {
      const panel = change.target.closest?.(PANEL_SELECTOR);
      if (panel) addShareEntry(panel);
      for (const node of change.addedNodes) {
        if (node.matches?.(PANEL_SELECTOR)) addShareEntry(node);
        node.querySelectorAll?.(PANEL_SELECTOR).forEach(addShareEntry);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('popstate', refresh);
  window.addEventListener('pagehide', () => closeModal());
  setInterval(refresh, 1000);
  refresh();
}

function toPopupStatus(state, loggedIn = true) {
  return { loggedIn, cardMode: Boolean(state?.cardMode), bound: Boolean(state?.bound) };
}

async function handlePopup(type, payload) {
  const auth = getAuth();
  if (!auth) {
    if (type === 'share.popupStatus') return toPopupStatus(null, false);
    throw new Error('请先登录 B 站');
  }
  const config = await settings;
  if (!config.shareEnabled || !getVideoId()) throw new Error('请启用私信分享并刷新 B 站视频页');
  let state = await request('share.state', { uid: auth.uid });
  if (type === 'share.popupStatus') return toPopupStatus(state);
  if (getAuth()?.uid !== auth.uid || !getVideoId()) throw new Error('页面或登录账号已切换');
  const modal = activeModal && ensureCurrent(activeModal) ? activeModal : null;
  if (modal?.sending) throw new Error('请等待当前分享发送完成');
  if (type === 'share.popupSetMode') {
    const enabled = payload?.enabled === true;
    if (!enabled || state.bound) {
      if (modal?.qr) cancelBinding(modal);
      state = await request('share.setCardMode', { uid: auth.uid, enabled });
      if (modal && ensureCurrent(modal)) {
        modal.state = state;
        renderCardControls(modal);
      }
      return toPopupStatus(state);
    }
  }
  if (!modal) closeModal();
  const dialog = modal || createModal(auth.uid, true);
  dialog.state = state;
  startBinding(dialog, type === 'share.popupSetMode');
  return toPopupStatus(state);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.channel !== CHANNEL) return false;
  let task;
  if (message.type === 'share.tvRequest') {
    if (sender.url !== chrome.runtime.getURL('background.js')) return false;
    if (!getVideoId()) {
      sendResponse({ ok: false, error: '扫码流程已结束。' });
      return false;
    }
    task = requestTvLogin(message.payload);
  } else if (POPUP_TYPES.has(message.type)) {
    task = handlePopup(message.type, message.payload);
  } else {
    return false;
  }
  void task.then(
    (data) => sendResponse({ ok: true, data }),
    (error) => sendResponse({ ok: false, error: error.message }),
  );
  return true;
});

void settings.then((config) => {
  if (config.shareEnabled) observeVideoPages();
}).catch((error) => logger.warn('设置加载失败', error));
