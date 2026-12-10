const API_IM = 'https://api.vc.bilibili.com';
const API_BILI = 'https://api.bilibili.com';

export { getAuth, readCookie } from '../shared/auth.js';

async function getJson(origin, path, params, signal) {
  const url = new URL(path, origin);
  url.search = new URLSearchParams(params).toString();
  const response = await fetch(url, { credentials: 'include', signal });
  if (!response.ok) throw new Error(`请求失败（HTTP ${response.status}）`);
  const json = await response.json();
  if (json.code !== 0) throw new Error(json.message || json.msg || `请求失败（${json.code}）`);
  return json.data;
}

export async function getRecentContacts(signal) {
  const data = await getJson(API_IM, '/session_svr/v1/session_svr/get_sessions', {
    session_type: '1', size: '20', sort_rule: '2', mobi_app: 'web', build: '0',
  }, signal);
  return (data?.session_list || [])
    .filter((session) => session.session_type === 1 && !session.system_msg_type)
    .map((session) => ({
      mid: String(session.talker_id),
      name: session.account_info?.name || `用户${session.talker_id}`,
      face: session.account_info?.face || '',
    }));
}

export async function getFollowings(uid, keyword, page, signal) {
  const endpoint = `/x/relation/followings${keyword ? '/search' : ''}`;
  const params = { vmid: uid, pn: String(page), ps: '20' };
  if (keyword) params.name = keyword;
  const data = await getJson(API_BILI, endpoint, params, signal);
  return {
    list: (data?.list || []).map((user) => ({
      mid: String(user.mid), name: user.uname, face: user.face,
    })),
    total: data?.total || 0,
  };
}

export async function getUserCards(mids, signal) {
  if (!mids.length) return {};
  return await getJson(API_BILI, '/x/polymer/pc-electron/v1/user/cards', {
    uids: mids.join(','),
  }, signal) || {};
}

export async function sendText(auth, receiverId, text) {
  const body = new URLSearchParams({
    'msg[sender_uid]': auth.uid,
    'msg[receiver_id]': receiverId,
    'msg[receiver_type]': '1',
    'msg[msg_type]': '1',
    'msg[msg_status]': '0',
    'msg[dev_id]': crypto.randomUUID(),
    'msg[timestamp]': String(Math.floor(Date.now() / 1000)),
    'msg[content]': JSON.stringify({ content: text }),
    csrf_token: auth.csrf,
    csrf: auth.csrf,
  });
  try {
    const response = await fetch(`${API_IM}/web_im/v1/web_im/send_msg`, {
      method: 'POST', credentials: 'include', body, signal: AbortSignal.timeout(15000),
    });
    if (response.status >= 500) {
      return { success: false, uncertain: true, error: '无法确认发送结果，请查看会话' };
    }
    const json = await response.json();
    if (json.code === 0) return { success: true };
    if (typeof json.code === 'number') {
      return { success: false, error: json.message || `发送失败（${json.code}）` };
    }
    return { success: false, uncertain: true, error: '无法确认发送结果，请查看会话' };
  } catch {
    return { success: false, uncertain: true, error: '无法确认发送结果，请查看会话' };
  }
}

export async function getVideoMetadata(videoId, signal) {
  const params = videoId.startsWith('BV') ? { bvid: videoId } : { aid: videoId.slice(2) };
  return getJson(API_BILI, '/x/web-interface/view', params, signal);
}
