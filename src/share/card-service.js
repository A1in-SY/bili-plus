import { md5 } from '../subtitle/md5.js';

export const CARD_ENDPOINT = 'https://grpc.biliapi.net/bilibili.im.interface.v1.ImInterface/SendMsg';
export const TV_LOGIN_PREFIX = 'https://passport.bilibili.com/x/passport-tv-login/qrcode/';
const AUTH_ERRORS = new Set(['-101', '-400', '-401', '-403', '-663']);
const UNCONFIRMED_GRPC_ERRORS = new Set(['1', '2', '4', '13', '14', '15']);
const TV_CLIENTS = [
  { key: 'bca7e84c2d947ac6', secret: '60698ba2f68e01ce44738920a0ffe768' },
  { key: '27eb53fc9058f8c3', secret: 'c2ed53a74eeefe3cf99fbd01d8c9c375' },
];
const RULE_ID = 1;
const TV_RULE_ID = 2;
const encoder = new TextEncoder();
const DEVICE_FINGERPRINT = 'b28f430ef249e556dbe1da9587ff4934';

function concat(chunks) {
  const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

function varint(value) {
  let remaining = BigInt(value);
  const bytes = [];
  while (remaining >= 128n) {
    bytes.push(Number(remaining & 127n) | 128);
    remaining >>= 7n;
  }
  return Uint8Array.from([...bytes, Number(remaining)]);
}

function integerField(tag, value) {
  return concat([varint(tag * 8), varint(value)]);
}

function bytesField(tag, value) {
  return concat([varint(tag * 8 + 2), varint(value.length), value]);
}

function stringField(tag, value) {
  return bytesField(tag, encoder.encode(value));
}

function deviceHeader(buvid) {
  const device = concat([
    integerField(1, 1),
    integerField(2, 9080300),
    stringField(3, buvid),
    stringField(4, 'android'),
    stringField(5, 'android'),
    stringField(7, 'bili'),
    stringField(8, 'Android'),
    stringField(9, 'generic'),
    stringField(10, '13'),
    stringField(11, DEVICE_FINGERPRINT),
    stringField(12, DEVICE_FINGERPRINT),
    stringField(14, DEVICE_FINGERPRINT),
    stringField(13, '9.8.0'),
    integerField(15, 0),
    bytesField(16, Uint8Array.of(14)),
    stringField(6, '742916975615'),
  ]);
  return btoa(String.fromCharCode(...device)).replace(/=+$/, '');
}

function cardFrame(uid, receiverId, videoInfo, deviceId) {
  const card = JSON.stringify({
    author: videoInfo.author || '',
    headline: '',
    id: videoInfo.aid,
    source: 5,
    thumb: videoInfo.cover || '',
    title: videoInfo.title || '',
  });
  const message = concat([
    integerField(1, uid),
    integerField(2, 1),
    integerField(3, receiverId),
    integerField(4, Date.now()),
    integerField(5, 7),
    stringField(6, card),
    integerField(16, 1),
  ]);
  const payload = concat([bytesField(1, message), stringField(5, deviceId)]);
  const frame = new Uint8Array(5 + payload.length);
  new DataView(frame.buffer).setUint32(1, payload.length, false);
  frame.set(payload, 5);
  return frame;
}

let headerRule;
function installCardHeaders() {
  // Fetch cannot set TE and Chromium drops a caller-supplied User-Agent.
  headerRule ??= chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules: [{
      id: RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'te', operation: 'set', value: 'trailers' },
          { header: 'user-agent', operation: 'set', value: 'Mozilla/5.0 BiliDroid/9.8.0 (bbcallen@gmail.com)' },
        ],
      },
      condition: {
        urlFilter: `|${CARD_ENDPOINT}|`,
        initiatorDomains: [chrome.runtime.id],
        requestMethods: ['post'],
        resourceTypes: ['xmlhttprequest'],
      },
    }],
  }).catch((error) => {
    headerRule = undefined;
    throw error;
  });
  return headerRule;
}

async function readCardResult(response) {
  const biliCode = response.headers.get('bili-status-code')?.trim();
  const grpcCode = response.headers.get('grpc-status')?.trim();
  if (!response.ok) {
    return {
      success: false,
      error: `HTTP ${response.status}`,
      authError: response.status === 401 || response.status === 403 || AUTH_ERRORS.has(biliCode),
      uncertain: (response.status === 408 || response.status >= 500) && (!biliCode || biliCode === '0'),
    };
  }
  if (biliCode && biliCode !== '0') {
    return { success: false, error: `B 站返回 ${biliCode}`, authError: AUTH_ERRORS.has(biliCode) };
  }
  if (grpcCode && grpcCode !== '0') {
    return {
      success: false,
      error: `gRPC ${grpcCode}`,
      authError: grpcCode === '16',
      uncertain: UNCONFIRMED_GRPC_ERRORS.has(grpcCode),
    };
  }
  if (biliCode === '0' || grpcCode === '0') return { success: true };

  // Chromium does not expose HTTP trailers. Accept a complete gRPC response frame as an acknowledgement.
  if (response.headers.get('content-type')?.startsWith('application/grpc')) {
    const body = new DataView(await response.arrayBuffer());
    if (body.byteLength >= 5 && body.getUint8(0) <= 1 && body.byteLength === 5 + body.getUint32(1)) {
      return { success: true };
    }
  }
  return { success: false, uncertain: true, error: '没有收到视频卡片的发送确认' };
}

export async function sendCard({ uid, receiverId, videoInfo, buvid, ticket }, binding) {
  if (!buvid || !ticket) return { success: false, error: '网页会话信息不完整，请刷新页面后重试' };

  let body;
  try {
    body = cardFrame(uid, receiverId, videoInfo, binding.deviceId);
    await installCardHeaders();
  } catch {
    return { success: false, error: '无法组装视频卡片请求' };
  }
  try {
    const response = await fetch(CARD_ENDPOINT, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
      headers: {
        'content-type': 'application/grpc',
        authorization: `identify_v1 ${binding.accessKey}`,
        'x-bili-mid': uid,
        buvid,
        'x-bili-ticket': ticket,
        'x-bili-device-bin': deviceHeader(buvid),
      },
      body,
    });
    return await readCardResult(response);
  } catch {
    return { success: false, uncertain: true, error: '网络超时或中断，卡片送达状态未知' };
  }
}

let tvHeaderRule;
function installTvHeaders() {
  // Passport rejects chrome-extension:// Origin with HTTP 412; stripping Origin keeps TV login page-independent.
  tvHeaderRule ??= chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [TV_RULE_ID],
    addRules: [{
      id: TV_RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'remove' },
        ],
      },
      condition: {
        urlFilter: `|${TV_LOGIN_PREFIX}`,
        initiatorDomains: [chrome.runtime.id],
        requestMethods: ['post'],
        resourceTypes: ['xmlhttprequest'],
      },
    }],
  }).catch((error) => {
    tvHeaderRule = undefined;
    throw error;
  });
  return tvHeaderRule;
}

function readTvAccount(value) {
  return {
    mid: typeof value?.mid === 'string' || typeof value?.mid === 'number' ? value.mid : null,
    access_token: typeof value?.access_token === 'string' ? value.access_token : null,
  };
}

function readTvResponse(text, action) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Number.isInteger(json?.code)) return null;
  const { code, data } = json;
  if (code !== 0 || !data || typeof data !== 'object') return { code };
  if (action === 'auth_code') {
    return {
      code,
      data: {
        auth_code: typeof data.auth_code === 'string' ? data.auth_code : null,
        url: typeof data.url === 'string' ? data.url : null,
      },
    };
  }
  return { code, data: { ...readTvAccount(data), token_info: readTvAccount(data.token_info) } };
}

export async function requestTvLogin(action, body) {
  if ((action !== 'auth_code' && action !== 'poll') || typeof body !== 'string' || !body || body.length > 4096) {
    throw new Error('扫码请求无效。');
  }
  await installTvHeaders();
  let response;
  let text;
  try {
    response = await fetch(TV_LOGIN_PREFIX + action, {
      method: 'POST',
      body: new URLSearchParams(body),
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    text = await response.text();
  } catch {
    throw new Error('扫码网络请求失败，请重试。');
  }
  return { status: response.status, body: readTvResponse(text, action) };
}

async function postTv(request, action, client, parameters) {
  const fields = {
    ...parameters,
    appkey: client.key,
    local_id: 0,
    ts: Math.floor(Date.now() / 1000),
  };
  const sorted = Object.keys(fields).sort()
    .map((key) => `${key}=${encodeURIComponent(fields[key])}`)
    .join('&');
  const form = new URLSearchParams({ ...fields, sign: md5(sorted + client.secret) });
  const { status, body } = await request(action, form.toString());
  if (status < 200 || status >= 300) throw new Error(`HTTP ${status}`);
  if (!body || !Number.isInteger(body.code)) throw new Error('B 站响应格式异常');
  return body;
}

export async function startTvLogin(request = requestTvLogin) {
  let failure;
  for (const client of TV_CLIENTS) {
    try {
      const result = await postTv(request, 'auth_code', client, {});
      const { auth_code: code, url } = result.data || {};
      if (result.code === 0 && typeof code === 'string' && code && typeof url === 'string' && url) {
        return { client, code, url };
      }
      failure = result.code === 0 ? 'B 站响应缺少二维码' : `B 站错误码 ${result.code}`;
    } catch (error) {
      failure = error.message;
    }
  }
  throw new Error(`获取二维码失败（${failure}），请重试。`);
}

export async function pollTvLogin({ client, code }, request = requestTvLogin) {
  const result = await postTv(request, 'poll', client, { auth_code: code });
  const data = result?.data || {};
  const accessKey = data.access_token || data.token_info?.access_token;
  if (result?.code !== 0 || typeof accessKey !== 'string' || !accessKey) return null;
  return {
    accountId: String(data.mid || data.token_info?.mid || ''),
    accessKey,
    deviceId: crypto.randomUUID(),
  };
}
