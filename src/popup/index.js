import { getSettings, request, sendToTab } from '../shared/client.js';

const byId = (id) => document.getElementById(id);
const switches = {
  subtitleEnabled: byId('subtitle-enabled'),
  imEnabled: byId('im-enabled'),
  shareEnabled: byId('share-enabled'),
  lotteryResultEnabled: byId('lottery-result-enabled'),
};

const versionBadge = byId('version');
const feedback = byId('feedback');
const shareSubpanel = byId('share-subpanel');
const shareAccount = byId('share-account');
const shareHint = byId('share-hint');
const cardMode = byId('card-mode');
const cardBind = byId('card-bind');
const cardState = byId('card-state');

let settings;
let activeTab;
let isVideoTab = false;
let account;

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

function showSettings() {
  for (const [key, input] of Object.entries(switches)) {
    input.checked = settings[key];
    input.disabled = false;
  }
  showAccount();
}

function showAccount() {
  const showSubpanel = settings.shareEnabled;
  shareSubpanel.hidden = !showSubpanel;
  shareAccount.hidden = !showSubpanel || !account?.loggedIn;
  shareHint.hidden = !showSubpanel || !!account?.loggedIn;

  if (shareHint.hidden) {
    shareHint.textContent = '';
  } else if (account) {
    shareHint.textContent = '登录 B 站后，可切换视频卡片发送并扫码绑定';
  } else if (isVideoTab) {
    shareHint.textContent = '刷新当前视频页后，可管理卡片发送与扫码绑定';
  } else {
    shareHint.textContent = '在 B 站视频页打开本面板，可管理卡片发送与扫码绑定';
  }

  const bound = Boolean(account?.bound);
  cardMode.checked = Boolean(account?.cardMode);
  cardBind.textContent = bound ? '重新绑定' : '扫码绑定';
  cardState.textContent = bound ? '已绑定当前账号' : '未绑定当前账号';
  cardState.dataset.bound = String(bound);
  cardBind.disabled = cardMode.disabled = shareAccount.hidden;
}

async function updateSetting(event) {
  const input = event.currentTarget;
  const key = Object.keys(switches).find((name) => switches[name] === input);
  const checked = input.checked;
  for (const item of Object.values(switches)) item.disabled = true;
  try {
    settings = await request('settings.set', { key, value: checked });
    report('已保存，刷新对应 B 站页面生效', 'saved');
  } catch {
    report('保存失败，请重试', 'error');
  } finally {
    showSettings();
  }
}

async function updateCard(type, payload) {
  cardBind.disabled = cardMode.disabled = true;
  try {
    account = await sendToTab(activeTab.id, type, payload);
    const bindingStarted = type === 'share.popupBind' || (payload?.enabled && !account.bound);
    if (bindingStarted) window.close();
    else report(account.cardMode ? '已开启视频卡片发送' : '已切换为纯文本链接发送', 'saved');
  } catch (error) {
    report(error.message || '操作失败，请刷新视频页后重试', 'error');
  } finally {
    showAccount();
  }
}

async function initialize() {
  showVersion();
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
    isVideoTab = Boolean(activeTab?.url?.startsWith('https://www.bilibili.com/video/'));
    if (!isVideoTab) return;
    account = await sendToTab(activeTab.id, 'share.popupStatus');
    showAccount();
  } catch {
    // The content script may be disabled or the tab may predate installation.
    showAccount();
    return;
  }
  cardMode.addEventListener('change', () => updateCard('share.popupSetMode', { enabled: cardMode.checked }));
  cardBind.addEventListener('click', () => updateCard('share.popupBind'));
}

void initialize();
