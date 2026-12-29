import { CHANNEL } from './shared/client.js';
import { DEFAULT_SETTINGS, readSettings } from './shared/settings.js';
import { pollTvLogin, sendCard, startTvLogin } from './share/card-service.js';
import { buildShareParams, parseShareResult, SHARE_CLICK_URL } from './dynamic/share-content.js';
import { createIpService } from './ip/service.js';
import { readSubtitlePage } from './subtitle/page.js';

const trustedStorage = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const videoOrigin = 'https://www.bilibili.com';
const messageOrigin = 'https://message.bilibili.com';
const popupUrl = chrome.runtime.getURL('popup.html');
const subtitlePaths = new Set(['/x/web-interface/view', '/x/web-interface/nav', '/x/player/wbi/v2']);
const imShareTypes = new Set(['share.state', 'share.sendCard']);
const qrFlows = new Map();
const writeQueue = new Map();
const settingsKey = 'settings';
const shareHeaderRuleId = 1;
const ipService = createIpService();
const ipSpaceScopes = new Set(['video', 'list', 'dynamic', 'bili']);
const ipArticleScopes = new Set(['dynamic', 'bili']);
const biliExtraPrefixes = [
  '/bangumi/play/',
  '/cheese/play/',
  '/read/',
  '/v/topic/detail',
  '/festival/',
  '/blackboard/',
  '/blackroom/ban/',
];

async function installShareHeaderRule() {
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [shareHeaderRuleId],
      addRules: [{
        id: shareHeaderRuleId,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [
            { header: 'origin', operation: 'remove' },
            { header: 'referer', operation: 'set', value: 'https://www.bilibili.com/' },
          ],
        },
        condition: {
          urlFilter: '||api.bilibili.com/x/share/click',
          resourceTypes: ['xmlhttprequest'],
          initiatorDomains: [chrome.runtime.id],
        },
      }],
    });
  } catch {
    // 修改请求头失败时仍尝试直接请求。
  }
}

const shareHeaderReady = installShareHeaderRule();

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
  if (!url) return null;
  if (url.origin === messageOrigin) return 'im';
  if (url.origin === 'https://t.bilibili.com' || url.origin === 'https://space.bilibili.com') return 'dynamic';
  if (url.origin === 'https://live.bilibili.com') return 'bili';
  if (url.origin === 'https://manga.bilibili.com' && url.pathname.startsWith('/detail/')) return 'bili';
  if (url.origin !== videoOrigin) return null;
  if (url.pathname.startsWith('/opus/')) return 'dynamic';
  if (url.pathname.startsWith('/video/')) return 'video';
  if (url.pathname.startsWith('/list/')) return 'list';
  if (biliExtraPrefixes.some((prefix) => url.pathname.startsWith(prefix))) return 'bili';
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
    if (enabled && !state.bound) throw new Error('请先扫码绑定视频卡片授权。');
    state.cardMode = enabled;
    await saveShareState(uid, state);
    return state;
  });
}

async function unbindCard(uid) {
  return serializeWrite(shareKey(uid), async () => {
    await chrome.storage.local.remove(cardKey(uid));
    ipService.clearSpaceCache();
    const { state } = await getAccount(uid);
    state.cardMode = false;
    await saveShareState(uid, state);
    return state;
  });
}

async function getCurrentBiliAccount() {
  let response;
  try {
    response = await fetch('https://api.bilibili.com/x/web-interface/nav', {
      credentials: 'include',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error('网络异常，无法检测 B 站登录状态。');
  }
  if (!response.ok) throw new Error(`检测登录态失败（HTTP ${response.status}）。`);
  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error('登录态响应异常，请重试。');
  }
  const data = json?.data;
  if (json?.code === 0 && data?.isLogin && isUid(data.mid)) {
    return {
      loggedIn: true,
      uid: String(data.mid),
      uname: typeof data.uname === 'string' ? data.uname : '',
    };
  }
  if (json?.code === -101 || data?.isLogin === false) {
    return { loggedIn: false, uid: '', uname: '' };
  }
  throw new Error(json?.message || '检测登录态失败，请重试。');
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

async function startQr(uid, owner) {
  const now = Date.now();
  for (const [key, flow] of qrFlows) {
    if (flow.expiresAt <= now) qrFlows.delete(key);
  }
  const flow = { uid, sessionId: crypto.randomUUID(), expiresAt: now + 120000 };
  qrFlows.set(owner, flow);
  try {
    const login = await startTvLogin();
    if (qrFlows.get(owner) !== flow) throw new Error('扫码流程已结束。');
    flow.login = login;
    return { sessionId: flow.sessionId, url: login.url };
  } catch (error) {
    if (qrFlows.get(owner) === flow) qrFlows.delete(owner);
    throw error;
  }
}

async function pollQr(uid, owner, sessionId) {
  const flow = qrFlows.get(owner);
  if (!flow?.login || flow.uid !== uid || flow.sessionId !== sessionId || flow.expiresAt <= Date.now()) {
    return { status: 'failed', error: '二维码已失效，请重新扫码。' };
  }
  if (flow.polling) return { status: 'pending' };
  flow.polling = true;
  try {
    const binding = await pollTvLogin(flow.login);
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
      ipService.clearSpaceCache();
      qrFlows.delete(owner);
      return { status: 'bound' };
    });
  } catch {
    return { status: 'pending' };
  } finally {
    flow.polling = false;
  }
}

function cancelQr(uid, owner, sessionId) {
  const flow = qrFlows.get(owner);
  if (flow?.uid === uid && flow.sessionId === sessionId) qrFlows.delete(owner);
  return null;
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

async function handlePopupCard(type, payload) {
  if (type === 'card.status') {
    const user = await getCurrentBiliAccount();
    if (!user.loggedIn) {
      return { loggedIn: false, uid: '', uname: '', bound: false, cardMode: false };
    }
    const { state } = await getAccount(user.uid);
    return {
      loggedIn: true,
      uid: user.uid,
      uname: user.uname,
      bound: state.bound,
      cardMode: state.cardMode,
    };
  }
  if (!isUid(payload?.uid)) throw new Error('请先登录 B 站。');
  const uid = String(payload.uid);
  switch (type) {
    case 'card.setMode': {
      const state = await setCardMode(uid, payload.enabled);
      return { bound: state.bound, cardMode: state.cardMode };
    }
    case 'card.unbind': {
      const state = await unbindCard(uid);
      return { bound: state.bound, cardMode: state.cardMode };
    }
    case 'card.qrStart':
      return startQr(uid, 'popup');
    case 'card.qrPoll':
      return pollQr(uid, 'popup', payload.sessionId);
    case 'card.qrCancel':
      return cancelQr(uid, 'popup', payload.sessionId);
    default:
      throw new Error('卡片授权操作无效。');
  }
}

async function handleShare(type, payload, sender, scope) {
  if (!isUid(payload?.uid)) throw new Error('请先登录 B 站。');
  const uid = String(payload.uid);
  const owner = `${sender.tab.id}/${sender.documentId}`;
  switch (type) {
    case 'share.state': {
      const { state } = await getAccount(uid);
      return scope === 'im' ? { bound: state.bound } : state;
    }
    case 'share.setCardMode':
      return setCardMode(uid, payload.enabled);
    case 'share.updateHistory':
      return updateHistory(uid, payload.targets);
    case 'share.qrStart':
      return startQr(uid, owner);
    case 'share.qrPoll':
      return pollQr(uid, owner, payload.sessionId);
    case 'share.qrCancel':
      return cancelQr(uid, owner, payload.sessionId);
    case 'share.sendCard':
      return shareCard(uid, payload);
    default:
      throw new Error('分享操作无效。');
  }
}

const chargingCache = new Map();
const chargingRequests = new Map();
const chargingCacheTtl = 10 * 60 * 1000;
const chargingCacheLimit = 200;

async function fetchChargingContent({ oid } = {}) {
  const id = typeof oid === 'string' ? oid : '';
  if (!/^[1-9]\d{0,19}$/.test(id)) throw new Error('动态 ID 无效。');

  const cached = chargingCache.get(id);
  if (cached && Date.now() - cached.at < chargingCacheTtl) return cached.data;
  if (chargingRequests.has(id)) return chargingRequests.get(id);

  const task = (async () => {
    await shareHeaderReady;
    const body = buildShareParams(id, `bili-plus-${crypto.randomUUID()}`);
    let response;
    try {
      response = await fetch(SHARE_CLICK_URL, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        referrer: 'https://www.bilibili.com/',
        signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
    } catch {
      throw new Error('网络异常，无法获取充电专属内容。');
    }
    if (!response.ok) throw new Error(`获取充电专属内容失败（HTTP ${response.status}）。`);
    let json;
    try {
      json = await response.json();
    } catch {
      throw new Error('获取充电专属内容失败，响应异常。');
    }
    if (json?.code !== 0) throw new Error(json?.message || '获取充电专属内容失败。');
    const parsed = parseShareResult(json.data);
    if (!parsed) throw new Error('该动态没有可获取的文字内容。');
    const data = { oid: id, content: parsed.content.slice(0, 20000), link: parsed.link, image: parsed.image };
    chargingCache.set(id, { at: Date.now(), data });
    if (chargingCache.size > chargingCacheLimit) {
      chargingCache.delete(chargingCache.keys().next().value);
    }
    return data;
  })().finally(() => chargingRequests.delete(id));

  chargingRequests.set(id, task);
  return task;
}

async function handleIp(type, payload, scope) {
  switch (type) {
    case 'ip.space': {
      if (!ipSpaceScopes.has(scope)) throw new Error('当前页面无法访问该操作。');
      if (!isUid(payload?.vmid)) throw new Error('目标用户 ID 无效。');
      if (!isUid(payload?.uid)) return { location: '', status: 'unlogged' };
      const { state, binding } = await getAccount(String(payload.uid));
      if (!state.bound || !binding?.accessKey) return { location: '', status: 'unbound' };
      return ipService.fetchSpaceIp(String(payload.vmid), binding);
    }
    case 'ip.video': {
      if (scope !== 'video' && scope !== 'list') throw new Error('当前页面无法访问该操作。');
      const bvid = typeof payload?.bvid === 'string' && /^BV[0-9A-Za-z]+$/.test(payload.bvid) ? payload.bvid : '';
      const aid = isUid(payload?.aid) ? String(payload.aid) : '';
      if (!bvid && !aid) throw new Error('视频 ID 无效。');
      return ipService.fetchVideoIp({ bvid, aid });
    }
    case 'ip.article': {
      if (!ipArticleScopes.has(scope)) throw new Error('当前页面无法访问该操作。');
      if (!isUid(payload?.cv)) throw new Error('专栏 ID 无效。');
      return ipService.fetchArticleIp(String(payload.cv));
    }
    default:
      throw new Error('IP 查询操作无效。');
  }
}

async function handleMessage({ type, payload }, sender) {
  const scope = scopeFor(sender);
  if (!scope) throw new Error('当前页面无法访问扩展操作。');
  await trustedStorage;
  if (type === 'settings.get') return readSettings();
  if (scope === 'popup' && type === 'settings.set') return setSetting(payload);
  if (scope === 'popup' && type.startsWith('card.')) return handlePopupCard(type, payload);
  if (type.startsWith('ip.')) return handleIp(type, payload, scope);
  if (scope === 'video' || scope === 'list') {
    if (type === 'subtitle.page') return getSubtitlePage(payload, sender);
    if (type === 'subtitle.fetch') return fetchSubtitle(payload);
  }
  if (scope === 'dynamic' && type === 'dynamic.chargingContent') return fetchChargingContent(payload);
  if (scope === 'video' && type.startsWith('share.')) return handleShare(type, payload, sender, scope);
  if (scope === 'im' && imShareTypes.has(type)) return handleShare(type, payload, sender, scope);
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
