import QRCode from 'qrcode';
import { getSettings, request, sendToTab } from '../shared/client.js';

const byId = (id) => document.getElementById(id);
const switches = {
  subtitleEnabled: byId('subtitle-enabled'),
  imQuoteEnabled: byId('im-quote-enabled'),
  imImageEnabled: byId('im-image-enabled'),
  imVideoCardEnabled: byId('im-video-card-enabled'),
  shareEnabled: byId('share-enabled'),
  lotteryResultEnabled: byId('lottery-result-enabled'),
  chargingContentEnabled: byId('charging-content-enabled'),
  ipEnabled: byId('ip-enabled'),
  commentIpEnabled: byId('comment-ip-enabled'),
  spaceIpEnabled: byId('space-ip-enabled'),
  hoverCardIpEnabled: byId('hover-card-ip-enabled'),
  contentIpEnabled: byId('content-ip-enabled'),
};

const TABS = ['general', 'video', 'dynamic', 'im'];
const IP_SETTING_KEYS = new Set([
  'ipEnabled',
  'commentIpEnabled',
  'spaceIpEnabled',
  'hoverCardIpEnabled',
  'contentIpEnabled',
]);

const versionBadge = byId('version');
const feedback = byId('feedback');
const mainView = byId('main-view');
const authView = byId('auth-view');
const authTrigger = byId('auth-trigger');
const authPillLabel = byId('auth-pill-label');
const authBack = byId('auth-back');
const tabButtons = Array.from(document.querySelectorAll('.tab-btn[data-tab]'));
const tabPanels = Array.from(document.querySelectorAll('.tab-panel[data-panel]'));
const shareSubpanel = byId('share-subpanel');
const ipSubpanel = byId('ip-subpanel');
const cardMode = byId('card-mode');
const cardState = byId('card-state');
const cardStateText = byId('card-state-text');
const cardDesc = byId('card-desc');
const cardBind = byId('card-bind');
const cardUnbind = byId('card-unbind');
const qrPanel = byId('card-qr-panel');
const qrBox = byId('card-qr-box');
const qrHint = byId('card-qr-hint');
const qrCancel = byId('card-qr-cancel');

const sleep = (delay) => new Promise((resolve) => setTimeout(resolve, delay));

let settings;
let activeTab;
let activeSection = 'general';
let userPickedTab = false;
let authViewOpen = false;
let account = null; // null while loading; { loggedIn, uid, uname, bound, cardMode } | { error }
let busy = false;
let qrFlow = null; // { uid, sessionId, enableMode, returnOnSuccess }

function report(message, state = 'idle') {
  feedback.textContent = message;
  feedback.dataset.state = state;
  feedback.classList.toggle('error', state === 'error');
}

function showVersion() {
  const version = chrome.runtime?.getManifest?.()?.version;
  if (!version) return;
  versionBadge.textContent = `v${version}`;
  versionBadge.hidden = false;
}

function setTab(name, { byUser = false, focus = false } = {}) {
  if (!TABS.includes(name)) return;
  if (byUser) userPickedTab = true;
  activeSection = name;
  for (const btn of tabButtons) {
    const selected = btn.dataset.tab === name;
    btn.setAttribute('aria-selected', String(selected));
    btn.tabIndex = selected ? 0 : -1;
    if (selected && focus) btn.focus();
  }
  for (const panel of tabPanels) {
    panel.hidden = panel.dataset.panel !== name;
  }
}

function setAuthViewOpen(open) {
  authViewOpen = Boolean(open);
  mainView.hidden = authViewOpen;
  authView.hidden = !authViewOpen;
  authTrigger.setAttribute('aria-expanded', String(authViewOpen));
  if (!authViewOpen && qrFlow) {
    cancelQr();
  }
}

async function notifyActiveTab(type, payload) {
  const tabId = activeTab?.id;
  const tabUrl = activeTab?.url || '';
  if (tabId == null || tabUrl.startsWith('chrome://') || tabUrl.startsWith('chrome-extension://')) {
    return false;
  }
  try {
    await sendToTab(tabId, type, payload);
    return true;
  } catch {
    return false;
  }
}

async function detectInitialTab() {
  const tabUrl = activeTab?.url || '';
  if (tabUrl.startsWith('https://www.bilibili.com/video/') || tabUrl.startsWith('https://www.bilibili.com/list/')) {
    if (!userPickedTab) setTab('video');
    return;
  }
  if (
    tabUrl.startsWith('https://t.bilibili.com/')
    || tabUrl.startsWith('https://space.bilibili.com/')
    || tabUrl.startsWith('https://www.bilibili.com/opus/')
  ) {
    if (!userPickedTab) setTab('dynamic');
    return;
  }
  if (tabUrl.startsWith('https://message.bilibili.com/')) {
    if (!userPickedTab) setTab('im');
    return;
  }
  if (
    tabUrl.startsWith('https://www.bilibili.com/read/')
    || tabUrl.startsWith('https://www.bilibili.com/bangumi/play/')
    || tabUrl.startsWith('https://www.bilibili.com/cheese/play/')
    || tabUrl.startsWith('https://www.bilibili.com/v/topic/detail')
    || tabUrl.startsWith('https://www.bilibili.com/festival/')
    || tabUrl.startsWith('https://www.bilibili.com/blackboard/')
    || tabUrl.startsWith('https://www.bilibili.com/blackroom/ban/')
    || tabUrl.startsWith('https://live.bilibili.com/')
    || tabUrl.startsWith('https://manga.bilibili.com/detail/')
  ) {
    if (!userPickedTab) setTab('general');
    return;
  }
  const tabId = activeTab?.id;
  if (tabId == null || tabUrl.startsWith('chrome://') || tabUrl.startsWith('chrome-extension://')) {
    return;
  }
  try {
    const info = await sendToTab(tabId, 'popup.detectTab');
    if (!userPickedTab && TABS.includes(info?.tab)) {
      setTab(info.tab);
    }
  } catch {
    // Non-Bilibili tab or unrefreshed tab; keep default first tab.
  }
}

function showAccount() {
  const qrActive = Boolean(qrFlow);
  shareSubpanel.hidden = !settings?.shareEnabled;
  ipSubpanel.hidden = !settings?.ipEnabled;

  if (!account) {
    authTrigger.dataset.state = 'loading';
    authPillLabel.textContent = '检测中…';
    authTrigger.title = '正在检测 App 授权状态';
    cardState.dataset.state = 'loading';
    cardStateText.textContent = '正在检测 B 站登录态…';
    cardDesc.textContent = '视频卡片发送与主页 IP 属地共用';
    cardBind.hidden = true;
    cardUnbind.hidden = true;
    cardMode.checked = false;
    cardMode.disabled = true;
    return;
  }

  if (account.error) {
    authTrigger.dataset.state = 'error';
    authPillLabel.textContent = '检测失败';
    authTrigger.title = `App 授权：${account.error}`;
    cardState.dataset.state = 'error';
    cardStateText.textContent = '登录态检测失败';
    cardDesc.textContent = account.error;
    cardBind.textContent = '重试';
    cardBind.hidden = false;
    cardBind.disabled = busy;
    cardUnbind.hidden = true;
    cardMode.checked = false;
    cardMode.disabled = true;
    return;
  }

  if (!account.loggedIn) {
    authTrigger.dataset.state = 'logged-out';
    authPillLabel.textContent = '未登录';
    authTrigger.title = '未登录 B 站，登录后可绑定 App 授权';
    cardState.dataset.state = 'logged-out';
    cardStateText.textContent = '未登录 B 站';
    cardDesc.textContent = '登录任意 B 站网页后，可扫码绑定 App 授权';
    cardBind.textContent = '重新检测';
    cardBind.hidden = false;
    cardBind.disabled = busy;
    cardUnbind.hidden = true;
    cardMode.checked = false;
    cardMode.disabled = true;
    return;
  }

  const label = account.uname || `UID ${account.uid}`;
  const bound = Boolean(account.bound);
  authTrigger.dataset.state = bound ? 'bound' : 'unbound';
  authPillLabel.textContent = bound ? '已绑定' : '未绑定';
  authTrigger.title = `App 授权：${label} · ${bound ? '已绑定' : '未绑定'}（点击管理）`;

  cardState.dataset.state = bound ? 'bound' : 'unbound';
  cardStateText.textContent = bound ? `${label} · 已绑定` : `${label} · 未绑定`;
  cardDesc.textContent = '视频卡片发送与主页 IP 属地共用';
  cardBind.textContent = bound ? '重新绑定' : '扫码绑定';
  cardBind.hidden = qrActive;
  cardBind.disabled = busy;
  cardUnbind.hidden = !bound || qrActive;
  cardUnbind.disabled = busy;

  cardMode.checked = Boolean(account.cardMode || qrFlow?.enableMode);
  cardMode.disabled = busy || qrActive || !settings?.shareEnabled;
}

function showSettings() {
  for (const [key, input] of Object.entries(switches)) {
    input.checked = settings[key];
    input.disabled = false;
  }
  showAccount();
}

function cancelQr({ clearPanel = true } = {}) {
  const flow = qrFlow;
  qrFlow = null;
  if (flow?.sessionId) {
    void request('card.qrCancel', { uid: flow.uid, sessionId: flow.sessionId }).catch(() => {});
  }
  if (clearPanel) {
    qrPanel.hidden = true;
    qrBox.hidden = true;
    qrBox.replaceChildren();
    qrHint.textContent = '';
  }
  showAccount();
}

async function startQr({ enableMode = false, returnOnSuccess = false, hint } = {}) {
  if (!account?.loggedIn || busy || qrFlow) return;
  if (!authViewOpen) setAuthViewOpen(true);
  const flow = { uid: account.uid, enableMode, returnOnSuccess, sessionId: '' };
  qrFlow = flow;
  qrPanel.hidden = false;
  qrBox.hidden = true;
  qrBox.replaceChildren();
  qrHint.textContent = '正在获取二维码…';
  showAccount();

  const isActive = () => qrFlow === flow;
  try {
    const { sessionId, url } = await request('card.qrStart', { uid: flow.uid });
    if (!isActive()) {
      void request('card.qrCancel', { uid: flow.uid, sessionId }).catch(() => {});
      return;
    }
    flow.sessionId = sessionId;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'B 站 App 扫码绑定二维码');
    await QRCode.toCanvas(canvas, url, { width: 160, margin: 1 });
    if (!isActive()) return;
    qrBox.replaceChildren(canvas);
    qrBox.hidden = false;
    qrHint.textContent = hint || (enableMode
      ? '请用 B 站 App 扫码确认（绑定后自动开启视频卡片发送）'
      : '请用 B 站 App 扫码确认（需与网页端同一 B 站账号）');

    while (isActive()) {
      await sleep(1500);
      if (!isActive()) return;
      const result = await request('card.qrPoll', { uid: flow.uid, sessionId });
      if (!isActive()) return;
      if (result.status === 'pending') continue;
      if (result.status !== 'bound') throw new Error(result.error || '绑定未完成，请重新扫码');

      account.bound = true;
      if (enableMode) {
        const updated = await request('card.setMode', { uid: flow.uid, enabled: true });
        if (!isActive()) return;
        account.cardMode = Boolean(updated.cardMode);
      }
      cancelQr();
      await Promise.all([
        notifyActiveTab('im.stateUpdated', { settings, bound: true }),
        notifyActiveTab('share.stateUpdated', { bound: true, cardMode: account.cardMode }),
        notifyActiveTab('ip.stateUpdated', { settings, authChanged: true }),
      ]);
      if (returnOnSuccess && authViewOpen) {
        setAuthViewOpen(false);
      }
      report(enableMode ? '已绑定并开启视频卡片发送' : 'App 授权已绑定', 'saved');
      return;
    }
  } catch (error) {
    if (!isActive()) return;
    cancelQr();
    report(error.message || '扫码绑定失败，请重试', 'error');
  }
}

async function refreshAccount() {
  account = null;
  showAccount();
  try {
    account = await request('card.status');
  } catch (error) {
    account = { error: error.message || '无法连接 B 站，请重试' };
  }
  showAccount();
}

async function handleBindClick() {
  if (account?.error || !account?.loggedIn) {
    await refreshAccount();
    return;
  }
  await startQr({ enableMode: false, returnOnSuccess: false });
}

async function handleUnbindClick() {
  if (!account?.loggedIn || !account.bound || busy) return;
  cancelQr();
  busy = true;
  showAccount();
  try {
    const updated = await request('card.unbind', { uid: account.uid });
    account.bound = Boolean(updated.bound);
    account.cardMode = Boolean(updated.cardMode);
    await Promise.all([
      notifyActiveTab('im.stateUpdated', { settings, bound: false }),
      notifyActiveTab('share.stateUpdated', { bound: false, cardMode: false }),
      notifyActiveTab('ip.stateUpdated', { settings, authChanged: true }),
    ]);
    report('已解除当前账号的 App 授权绑定', 'saved');
  } catch (error) {
    report(error.message || '解绑失败，请重试', 'error');
  } finally {
    busy = false;
    showAccount();
  }
}

async function handleCardModeChange() {
  if (!account?.loggedIn || busy || qrFlow) {
    showAccount();
    return;
  }
  const enabled = cardMode.checked;
  if (enabled && !account.bound) {
    await startQr({ enableMode: true, returnOnSuccess: true });
    return;
  }
  busy = true;
  showAccount();
  try {
    const updated = await request('card.setMode', { uid: account.uid, enabled });
    account.bound = Boolean(updated.bound);
    account.cardMode = Boolean(updated.cardMode);
    await notifyActiveTab('share.stateUpdated', { bound: account.bound, cardMode: account.cardMode });
    report(account.cardMode ? '已开启视频卡片发送' : '已切换为纯文本链接发送', 'saved');
  } catch (error) {
    report(error.message || '切换失败，请重试', 'error');
  } finally {
    busy = false;
    showAccount();
  }
}

async function updateSetting(event) {
  const input = event.currentTarget;
  const key = Object.keys(switches).find((name) => switches[name] === input);
  const checked = input.checked;
  for (const item of Object.values(switches)) item.disabled = true;
  try {
    settings = await request('settings.set', { key, value: checked });
    let liveSynced = false;
    let liveScope = '当前私信页';
    if (key === 'imImageEnabled' || key === 'imVideoCardEnabled') {
      liveSynced = await notifyActiveTab('im.stateUpdated', {
        settings,
        bound: account?.loggedIn ? account.bound : undefined,
      });
    } else if (IP_SETTING_KEYS.has(key)) {
      liveScope = '当前页面';
      liveSynced = await notifyActiveTab('ip.stateUpdated', { settings });
    }
    if (key === 'imVideoCardEnabled' && checked && account?.loggedIn && !account.bound && !qrFlow) {
      report('已开启，请扫码绑定账号以发送视频卡片', 'saved');
      showSettings();
      void startQr({
        enableMode: false,
        returnOnSuccess: true,
        hint: '请用 B 站 App 扫码绑定，绑定后即可在私信粘贴视频卡片',
      });
      return;
    }
    if ((key === 'spaceIpEnabled' || key === 'hoverCardIpEnabled') && checked && account?.loggedIn && !account.bound) {
      report('已保存，完成右上角 App 授权后将显示主页/名片 IP 属地', 'saved');
      return;
    }
    report(liveSynced ? `已保存，${liveScope}立即生效` : '已保存，刷新对应 B 站页面生效', 'saved');
  } catch {
    report('保存失败，请重试', 'error');
  } finally {
    showSettings();
  }
}

function wireTabs() {
  for (const btn of tabButtons) {
    btn.addEventListener('click', () => setTab(btn.dataset.tab, { byUser: true }));
    btn.addEventListener('keydown', (event) => {
      const idx = TABS.indexOf(activeSection);
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        setTab(TABS[(idx + 1) % TABS.length], { byUser: true, focus: true });
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setTab(TABS[(idx - 1 + TABS.length) % TABS.length], { byUser: true, focus: true });
      }
    });
  }
}

async function initialize() {
  showVersion();
  wireTabs();
  authTrigger.addEventListener('click', () => setAuthViewOpen(!authViewOpen));
  authBack.addEventListener('click', () => setAuthViewOpen(false));
  cardBind.addEventListener('click', () => { void handleBindClick(); });
  cardUnbind.addEventListener('click', () => { void handleUnbindClick(); });
  qrCancel.addEventListener('click', () => cancelQr());
  cardMode.addEventListener('change', () => { void handleCardModeChange(); });
  window.addEventListener('pagehide', () => cancelQr({ clearPanel: false }));

  try {
    settings = await getSettings();
    showSettings();
  } catch {
    report('读取设置失败，请重新打开面板', 'error');
    return;
  }
  for (const input of Object.values(switches)) input.addEventListener('change', updateSetting);

  try {
    [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    activeTab = null;
  }
  await Promise.all([detectInitialTab(), refreshAccount()]);
}

void initialize();
