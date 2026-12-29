import { buildAppSignedQuery, deriveAppBuvid, extractSpaceIp, formatIpLocation } from './format.js';

export const APP_SPACE_ENDPOINT = 'https://app.bilibili.com/x/v2/space';
export const APP_VIEW_ENDPOINT = 'https://app.bilibili.com/x/v2/view';
export const ARTICLE_VIEWINFO_ENDPOINT = 'https://api.bilibili.com/x/article/viewinfo';
export const APP_IP_RULE_ID = 3;

const APP_CLIENT = Object.freeze({
  key: '1d8b6e7d45233436',
  secret: '560c52ccd288fed045859ed18bffd973',
});
const APP_BUILD = '8400300';
const APP_UA = 'Mozilla/5.0 BiliDroid/8.40.0 (bbcallen@gmail.com) os/android model/XQ-CT72 mobi_app/android build/8400300 channel/bili';

const POSITIVE_TTL = 30 * 60 * 1000;
const EMPTY_TTL = 10 * 60 * 1000;
const RATE_LIMIT_COOLDOWN = 60 * 1000;
const CACHE_LIMIT = 300;
const AUTH_ERROR_CODES = new Set([-101, -401, -663]);
const RATE_LIMIT_CODES = new Set([-352, -412, -509]);

let appHeaderRule;
export function installAppIpHeaders() {
  appHeaderRule ??= chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [APP_IP_RULE_ID],
    addRules: [{
      id: APP_IP_RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'remove' },
          { header: 'referer', operation: 'remove' },
          { header: 'user-agent', operation: 'set', value: APP_UA },
        ],
      },
      condition: {
        urlFilter: '||app.bilibili.com/x/v2/',
        initiatorDomains: [chrome.runtime.id],
        requestMethods: ['get'],
        resourceTypes: ['xmlhttprequest'],
      },
    }],
  }).catch((error) => {
    appHeaderRule = undefined;
    throw error;
  });
  return appHeaderRule;
}

function setLru(cache, key, entry) {
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > CACHE_LIMIT) {
    cache.delete(cache.keys().next().value);
  }
}

function getFresh(cache, key, now) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (now >= entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

export function createIpService({
  fetchImpl = (...args) => fetch(...args),
  ensureHeaders = installAppIpHeaders,
  now = () => Date.now(),
} = {}) {
  const spaceCache = new Map();
  const spaceRequests = new Map();
  const videoCache = new Map();
  const videoRequests = new Map();
  const articleCache = new Map();
  const articleRequests = new Map();
  let spaceCooldownUntil = 0;

  async function fetchSpaceIp(vmid, binding) {
    if (!binding?.accessKey) return { location: '', status: 'unbound' };
    const cached = getFresh(spaceCache, vmid, now());
    if (cached !== null) return { location: cached, status: cached ? 'ok' : 'empty' };
    if (now() < spaceCooldownUntil) return { location: '', status: 'rate_limited' };
    if (spaceRequests.has(vmid)) return spaceRequests.get(vmid);

    const task = (async () => {
      try {
        await ensureHeaders();
      } catch {
        // 规则安装失败时仍尝试直接请求。
      }
      const query = buildAppSignedQuery({
        access_key: binding.accessKey,
        build: APP_BUILD,
        c_locale: 'zh_CN',
        mobi_app: 'android',
        platform: 'android',
        ps: '1',
        s_locale: 'zh_CN',
        vmid,
      }, APP_CLIENT, Math.floor(now() / 1000));
      let response;
      try {
        response = await fetchImpl(`${APP_SPACE_ENDPOINT}?${query}`, {
          method: 'GET',
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
          headers: {
            buvid: deriveAppBuvid(binding.deviceId || binding.accountId),
          },
        });
      } catch {
        return { location: '', status: 'error' };
      }
      if (response.status === 412 || response.status === 429) {
        spaceCooldownUntil = now() + RATE_LIMIT_COOLDOWN;
        return { location: '', status: 'rate_limited' };
      }
      if (!response.ok) return { location: '', status: 'error' };
      let json;
      try {
        json = await response.json();
      } catch {
        return { location: '', status: 'error' };
      }
      if (RATE_LIMIT_CODES.has(json?.code)) {
        spaceCooldownUntil = now() + RATE_LIMIT_COOLDOWN;
        return { location: '', status: 'rate_limited' };
      }
      if (AUTH_ERROR_CODES.has(json?.code)) {
        return { location: '', status: 'auth_error' };
      }
      if (json?.code !== 0) return { location: '', status: 'error' };
      const location = extractSpaceIp(json.data);
      setLru(spaceCache, vmid, {
        value: location,
        expiresAt: now() + (location ? POSITIVE_TTL : EMPTY_TTL),
      });
      return { location, status: location ? 'ok' : 'empty' };
    })().finally(() => spaceRequests.delete(vmid));

    spaceRequests.set(vmid, task);
    return task;
  }

  async function fetchVideoIp({ bvid, aid } = {}) {
    const key = bvid ? `bvid:${bvid}` : `aid:${aid}`;
    const cached = getFresh(videoCache, key, now());
    if (cached !== null) return { location: cached, status: cached ? 'ok' : 'empty' };
    if (videoRequests.has(key)) return videoRequests.get(key);

    const task = (async () => {
      try {
        await ensureHeaders();
      } catch {
        // 规则安装失败时仍尝试直接请求。
      }
      const idParams = bvid ? { bvid } : { aid };
      const query = buildAppSignedQuery({
        ...idParams,
        build: APP_BUILD,
        mobi_app: 'android',
        platform: 'android',
      }, APP_CLIENT, Math.floor(now() / 1000));
      let response;
      try {
        response = await fetchImpl(`${APP_VIEW_ENDPOINT}?${query}`, {
          method: 'GET',
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        });
      } catch {
        return { location: '', status: 'error' };
      }
      if (!response.ok) return { location: '', status: 'error' };
      let json;
      try {
        json = await response.json();
      } catch {
        return { location: '', status: 'error' };
      }
      if (json?.code !== 0) return { location: '', status: 'error' };
      const location = formatIpLocation(json?.data?.pub_location);
      setLru(videoCache, key, {
        value: location,
        expiresAt: now() + (location ? POSITIVE_TTL : EMPTY_TTL),
      });
      return { location, status: location ? 'ok' : 'empty' };
    })().finally(() => videoRequests.delete(key));

    videoRequests.set(key, task);
    return task;
  }

  async function fetchArticleIp(cv) {
    const cached = getFresh(articleCache, cv, now());
    if (cached !== null) return { location: cached, status: cached ? 'ok' : 'empty' };
    if (articleRequests.has(cv)) return articleRequests.get(cv);

    const task = (async () => {
      let response;
      try {
        response = await fetchImpl(`${ARTICLE_VIEWINFO_ENDPOINT}?id=${encodeURIComponent(cv)}`, {
          method: 'GET',
          credentials: 'include',
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        });
      } catch {
        return { location: '', status: 'error' };
      }
      if (!response.ok) return { location: '', status: 'error' };
      let json;
      try {
        json = await response.json();
      } catch {
        return { location: '', status: 'error' };
      }
      if (json?.code !== 0) return { location: '', status: 'error' };
      const location = formatIpLocation(json?.data?.location);
      setLru(articleCache, cv, {
        value: location,
        expiresAt: now() + (location ? POSITIVE_TTL : EMPTY_TTL),
      });
      return { location, status: location ? 'ok' : 'empty' };
    })().finally(() => articleRequests.delete(cv));

    articleRequests.set(cv, task);
    return task;
  }

  function clearSpaceCache() {
    spaceCache.clear();
    spaceCooldownUntil = 0;
  }

  return { fetchSpaceIp, fetchVideoIp, fetchArticleIp, clearSpaceCache };
}
