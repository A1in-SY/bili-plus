import { CHANNEL } from './shared/client.js';
import { DEFAULT_SETTINGS, readSettings } from './shared/settings.js';
import { pollTvLogin, sendCard, startTvLogin } from './share/card-service.js';
import { readSubtitlePage } from './subtitle/page.js';

const trustedStorage = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const videoOrigin = 'https://www.bilibili.com';
const messageOrigin = 'https://message.bilibili.com';
const popupUrl = chrome.runtime.getURL('popup.html');
const subtitlePaths = new Set(['/x/web-interface/view', '/x/web-interface/nav', '/x/player/wbi/v2']);
const qrFlows = new Map();
const writeQueue = new Map();
const settingsKey = 'settings';

function urlOrNull(value) {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function scopeFor(sender) {
  if (sender.id !== chrome.runtime.id) return null;
  if (sender.url === popupUrl) return 'popup';
  if (sender.frameId !== 0 || !sender.tab || !sender.documentId) return null;
  const url = urlOrNull(sender.url);
  if (url?.origin === messageOrigin) return 'im';
  if (url?.origin === 'https://t.bilibili.com' || url?.origin === 'https://space.bilibili.com') return 'dynamic';
  if (url?.origin !== videoOrigin) return null;
  if (url.pathname.startsWith('/video/')) return 'video';
  if (url.pathname.startsWith('/list/')) return 'list';
  return null;
}

async function serializeWrite(key, write) {
  const previous = writeQueue.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(write);
  writeQueue.set(key, next);
  try {
    return await next;
  } finally {
    if (writeQueue.get(key) === next) writeQueue.delete(key);
  }
}

async function setSetting({ key, value } = {}) {
  if (!Object.hasOwn(DEFAULT_SETTINGS, key) || typeof value !== 'boolean') {
    throw new Error('设置项无效。');
  }
  return serializeWrite(settingsKey, async () => {
    const settings = { ...await readSettings(), [key]: value };
    await chrome.storage.local.set({ [settingsKey]: settings });
    return settings;
  });
}

async function getSubtitlePage(payload, sender) {
  const { operation, bvid, page, cid } = payload || {};
  const isTarget = /^BV[0-9A-Za-z]+$/.test(bvid || '') && Number.isSafeInteger(page) && page >= 1;
  const valid = operation === 'wbi' || (operation === 'target' && isTarget) ||
    (operation === 'tracks' && /^BV[0-9A-Za-z]+$/.test(bvid || '') && /^[1-9]\d*$/.test(String(cid)));
  if (!valid) throw new Error('播放器查询参数无效。');
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: sender.tab.id, documentIds: [sender.documentId] },
    world: 'MAIN',
    func: readSubtitlePage,
    args: [{ operation, bvid: bvid ?? null, page: page ?? null, cid: cid ?? null }],
  });
  return injection?.result ?? null;
}

async function fetchSubtitle({ url } = {}) {
  const target = urlOrNull(url);
  if (!target || target.protocol !== 'https:' || target.port || target.username || target.password) {
    throw new Error('字幕请求地址无效。');
  }
  const isApi = target.hostname === 'api.bilibili.com' && subtitlePaths.has(target.pathname);
  const isCdn = target.hostname === 'hdslb.com' || target.hostname.endsWith('.hdslb.com');
  if (!isApi && !isCdn) throw new Error('字幕请求地址不受支持。');

  const response = await fetch(target.href, {
    credentials: isApi ? 'include' : 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function isUid(uid) {
  return (typeof uid === 'string' || Number.isSafeInteger(uid)) && /^[1-9]\d{0,19}$/.test(String(uid));
}

const shareKey = (uid) => `share:${uid}`;
const cardKey = (uid) => `card:${uid}`;

async function getAccount(uid) {
  const stored = await chrome.storage.local.get([shareKey(uid), cardKey(uid)]);
  const data = stored[shareKey(uid)] || {};
  const binding = stored[cardKey(uid)];
  return {
    state: {
      recentSends: data.recentSends || [],
      combo: data.combo || null,
      cardMode: data.cardMode === true,
      bound: binding?.accountId === uid && !!binding.accessKey,
    },
    binding,
  };
}

function saveShareState(uid, { recentSends, combo, cardMode }) {
  return chrome.storage.local.set({ [shareKey(uid)]: { recentSends, combo, cardMode } });
}

async function setCardMode(uid, enabled) {
  if (typeof enabled !== 'boolean') throw new Error('发送模式无效。');
  return serializeWrite(shareKey(uid), async () => {
    const { state } = await getAccount(uid);
    if (enabled && !state.bound) throw new Error('请先扫码绑定视频卡片模式。');
    state.cardMode = enabled;
    await saveShareState(uid, state);
    return state;
  });
}

async function updateHistory(uid, targets) {
  if (!Array.isArray(targets) || targets.length > 10 || targets.some((target) => !isUid(target?.mid))) {
    throw new Error('转发记录无效。');
  }
  const members = [...new Map(targets.map((target) => [String(target.mid), {
    mid: target.mid,
    name: typeof target.name === 'string' ? target.name : '',
    face: typeof target.face === 'string' ? target.face : '',
  }])).values()];
  return serializeWrite(shareKey(uid), async () => {
    const { state } = await getAccount(uid);
    if (!members.length) return state;
    const now = Date.now();
    const mids = new Set(members.map((member) => String(member.mid)));
    state.recentSends = [
      ...members.map((member) => ({ ...member, lastSentAt: now })),
      ...state.recentSends.filter((entry) => !mids.has(String(entry.mid))),
    ].slice(0, 10);
    if (members.length >= 2) state.combo = { members, lastSentAt: now };
    await saveShareState(uid, state);
    return state;
  });
}

function requestTvFromVideo(sender, action, body) {
  // Passport accepts the video page origin. The isolated content script uses its normal Fetch origin.
  return chrome.tabs.sendMessage(sender.tab.id, {
    channel: CHANNEL,
    type: 'share.tvRequest',
    payload: { action, body },
  }, { documentId: sender.documentId }).then((response) => {
    if (!response?.ok) throw new Error('扫码网络请求失败');
    return response.data;
  }, () => {
    throw new Error('视频页不可用，请刷新后重试');
  });
}

async function startQr(uid, owner, sender) {
  const now = Date.now();
  for (const [key, flow] of qrFlows) {
    if (flow.expiresAt <= now) qrFlows.delete(key);
  }
  const flow = { uid, sessionId: crypto.randomUUID(), expiresAt: now + 120000 };
  qrFlows.set(owner, flow);
  try {
    const login = await startTvLogin((action, body) => requestTvFromVideo(sender, action, body));
    if (qrFlows.get(owner) !== flow) throw new Error('扫码流程已结束。');
    flow.login = login;
    return { sessionId: flow.sessionId, url: login.url };
  } catch (error) {
    if (qrFlows.get(owner) === flow) qrFlows.delete(owner);
    throw error;
  }
}

async function pollQr(uid, owner, sessionId, sender) {
  const flow = qrFlows.get(owner);
  if (!flow?.login || flow.uid !== uid || flow.sessionId !== sessionId || flow.expiresAt <= Date.now()) {
    return { status: 'failed', error: '二维码已失效，请重新扫码。' };
  }
  if (flow.polling) return { status: 'pending' };
  flow.polling = true;
  try {
    const binding = await pollTvLogin(flow.login, (action, body) => requestTvFromVideo(sender, action, body));
    if (qrFlows.get(owner) !== flow || flow.expiresAt <= Date.now()) {
      return { status: 'failed', error: '二维码已失效，请重新扫码。' };
    }
    if (!binding) return { status: 'pending' };
    if (binding.accountId !== uid) {
      qrFlows.delete(owner);
      return { status: 'failed', error: '扫码账号与网页账号不一致，请使用同一个 B 站账号。' };
    }
    return await serializeWrite(shareKey(uid), async () => {
      if (qrFlows.get(owner) !== flow) return { status: 'failed', error: '扫码流程已结束。' };
      await chrome.storage.local.set({ [cardKey(uid)]: binding });
      qrFlows.delete(owner);
      return { status: 'bound' };
    });
  } catch {
    return { status: 'pending' };
  } finally {
    flow.polling = false;
  }
}

async function shareCard(uid, payload) {
  const { state, binding } = await getAccount(uid);
  if (!state.bound) return { success: false, authError: true, error: '请重新扫码绑定。' };
  const { receiverId, videoInfo, buvid, ticket } = payload;
  const aid = Number(videoInfo?.aid);
  if (!isUid(receiverId) || !Number.isSafeInteger(aid) || aid <= 0) {
    return { success: false, error: '缺少有效的视频卡片信息。' };
  }
  const clean = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
  const result = await sendCard({
    uid,
    receiverId,
    videoInfo: {
      aid,
      title: clean(videoInfo.title, 1000),
      author: clean(videoInfo.author, 200),
      cover: clean(videoInfo.cover, 2048),
    },
    buvid: clean(buvid, 256),
    ticket: clean(ticket, 8192),
  }, binding);
  if (result.authError) {
    await serializeWrite(shareKey(uid), async () => {
      const latest = await getAccount(uid);
      if (latest.binding?.accessKey === binding.accessKey) await chrome.storage.local.remove(cardKey(uid));
    });
  }
  return result;
}

async function handleShare(type, payload, sender) {
  if (!isUid(payload?.uid)) throw new Error('请先登录 B 站。');
  const uid = String(payload.uid);
  const owner = `${sender.tab.id}/${sender.documentId}`;
  switch (type) {
    case 'share.state':
      return (await getAccount(uid)).state;
    case 'share.setCardMode':
      return setCardMode(uid, payload.enabled);
    case 'share.updateHistory':
      return updateHistory(uid, payload.targets);
    case 'share.qrStart':
      return startQr(uid, owner, sender);
    case 'share.qrPoll':
      return pollQr(uid, owner, payload.sessionId, sender);
    case 'share.qrCancel': {
      const flow = qrFlows.get(owner);
      if (flow?.uid === uid && flow.sessionId === payload.sessionId) qrFlows.delete(owner);
      return null;
    }
    case 'share.sendCard':
      return shareCard(uid, payload);
    default:
      throw new Error('分享操作无效。');
  }
}

async function handleMessage({ type, payload }, sender) {
  const scope = scopeFor(sender);
  if (!scope) throw new Error('当前页面无法访问扩展操作。');
  await trustedStorage;
  if (type === 'settings.get') return readSettings();
  if (scope === 'popup' && type === 'settings.set') return setSetting(payload);
  if (scope === 'video' || scope === 'list') {
    if (type === 'subtitle.page') return getSubtitlePage(payload, sender);
    if (type === 'subtitle.fetch') return fetchSubtitle(payload);
  }
  if (scope === 'video' && type.startsWith('share.')) return handleShare(type, payload, sender);
  throw new Error('当前页面无法访问该操作。');
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.channel !== CHANNEL || typeof message.type !== 'string') return false;
  handleMessage(message, sender).then(
    (data) => reply({ ok: true, data }),
    (error) => reply({ ok: false, error: error.message || '扩展操作失败。' }),
  );
  return true;
});
