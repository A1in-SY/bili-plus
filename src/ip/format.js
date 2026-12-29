import { md5 } from '../subtitle/md5.js';

const IP_PREFIX_PATTERN = /^IP\s*属地\s*[：:]\s*/iu;
const UID_PATTERN = /^[1-9]\d{0,19}$/;
const BVID_PATTERN = /^BV[0-9A-Za-z]+$/;

/**
 * 将各种来源的 IP 属地字符串统一规范为与 B 站 App 一致的「IP属地：XX」格式。
 * @param {unknown} raw
 * @returns {string}
 */
export function formatIpLocation(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(IP_PREFIX_PATTERN, '').trim();
  if (!cleaned) return '';
  return `IP属地：${cleaned}`;
}

/**
 * 从评论对象（reply / subReply）提取格式化后的 IP 属地。
 * @param {any} reply
 * @returns {string}
 */
export function extractCommentIp(reply) {
  return formatIpLocation(reply?.reply_control?.location);
}

/**
 * 从 app.bilibili.com/x/v2/space 的 data 中提取用户 IP 属地。
 * 兼容 card.space_tag 与 card.space_tag_bottom 两种位置。
 * @param {any} spaceData
 * @returns {string}
 */
export function extractSpaceIp(spaceData) {
  const card = spaceData?.card;
  if (!card || typeof card !== 'object') return '';
  const groups = [card.space_tag, card.space_tag_bottom];
  for (const tags of groups) {
    if (!Array.isArray(tags)) continue;
    const byType = tags.find((tag) => tag?.type === 'location' && typeof tag?.title === 'string');
    if (byType) {
      const formatted = formatIpLocation(byType.title);
      if (formatted) return formatted;
    }
    const byTitle = tags.find((tag) => typeof tag?.title === 'string' && IP_PREFIX_PATTERN.test(tag.title.trim()));
    if (byTitle) {
      const formatted = formatIpLocation(byTitle.title);
      if (formatted) return formatted;
    }
  }
  return '';
}

/**
 * 从 space.bilibili.com 的 pathname 提取目标 UID。
 * @param {string} pathname
 * @returns {string | null}
 */
export function extractSpaceUidFromPath(pathname) {
  if (typeof pathname !== 'string') return null;
  const match = pathname.match(/^\/([1-9]\d{0,19})(?:\/|$)/);
  return match ? match[1] : null;
}

/**
 * 从指向用户空间的 URL 提取 UID（支持 //space.bilibili.com/123、https://space.bilibili.com/123/...）。
 * @param {string} href
 * @returns {string | null}
 */
export function extractUidFromSpaceUrl(href) {
  if (typeof href !== 'string' || !href) return null;
  const match = href.match(/(?:^|\/\/)space\.bilibili\.com\/([1-9]\d{0,19})(?:[/?#]|$)/i);
  return match ? match[1] : null;
}

/**
 * 从专栏 URL pathname 提取 cv 号。
 * @param {string} pathname
 * @returns {string | null}
 */
export function extractCvFromPath(pathname) {
  if (typeof pathname !== 'string') return null;
  const match = pathname.match(/^\/read\/cv([1-9]\d{0,19})(?:\/|$)/i);
  return match ? match[1] : null;
}

/**
 * 从视频页或合集页 URL 提取 bvid 或 aid。
 * @param {{ pathname?: string, search?: string }} locationLike
 * @returns {{ bvid?: string, aid?: string } | null}
 */
export function extractVideoIdFromLocation(locationLike) {
  const pathname = typeof locationLike?.pathname === 'string' ? locationLike.pathname : '';
  const search = typeof locationLike?.search === 'string' ? locationLike.search : '';

  const bvMatch = pathname.match(/\/video\/(BV[0-9A-Za-z]+)(?:\/|$)/i);
  if (bvMatch && BVID_PATTERN.test(bvMatch[1])) {
    return { bvid: bvMatch[1] };
  }
  const avMatch = pathname.match(/\/video\/av([1-9]\d{0,19})(?:\/|$)/i);
  if (avMatch && UID_PATTERN.test(avMatch[1])) {
    return { aid: avMatch[1] };
  }
  if (pathname.startsWith('/list/')) {
    const params = new URLSearchParams(search);
    const bvid = params.get('bvid');
    if (bvid && BVID_PATTERN.test(bvid)) return { bvid };
    const aid = params.get('aid');
    if (aid && UID_PATTERN.test(aid)) return { aid };
  }
  return null;
}

/**
 * 构造带 B 站 App MD5 签名的查询串。
 * @param {Record<string, string | number>} params
 * @param {{ key: string, secret: string }} client
 * @param {number} [nowSeconds]
 * @returns {string}
 */
export function buildAppSignedQuery(params, client, nowSeconds) {
  const ts = nowSeconds ?? Math.floor(Date.now() / 1000);
  const fields = { ...params, appkey: client.key, ts };
  const sorted = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${encodeURIComponent(String(fields[key]))}`)
    .join('&');
  return `${sorted}&sign=${md5(sorted + client.secret)}`;
}

/**
 * 基于稳定种子生成符合 B 站 Android 客户端格式的 buvid（XX + 35位十六进制）。
 * @param {string} seed
 * @returns {string}
 */
export function deriveAppBuvid(seed) {
  const hash = md5(String(seed || 'bili-plus')).toUpperCase();
  return `XX${hash[2]}${hash[12]}${hash[22]}${hash}`;
}
