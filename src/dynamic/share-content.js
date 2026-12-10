export const SHARE_CLICK_URL = 'https://api.bilibili.com/x/share/click';
export const DYNAMIC_SHARE_ID = 'dt.dt-detail.0.0.pv';

const authorPrefix = /^\s*来自[^\n]*?哔哩哔哩动态[：:]\s*/u;
const shortLink = /https?:\/\/(?:b23\.tv|bili2233\.cn|bili23\.cn|bili22\.cn|bili33\.cn)\/[0-9A-Za-z]+/u;
const trailingLink = /\s*https?:\/\/(?:b23\.tv|bili2233\.cn|bili23\.cn|bili22\.cn|bili33\.cn)\/[0-9A-Za-z]+\s*$/u;
const validLink = /^https?:\/\/(?:b23\.tv|bili2233\.cn|bili23\.cn|bili22\.cn|bili33\.cn)\/[0-9A-Za-z]+$/u;
const imageHost = /(?:^|\.)(?:hdslb\.com|biliimg\.com)$/iu;
const chargingEmote = /\[UPOWER_\d+_([^\]]+)\]/gu;

/**
 * 判断动态卡片里的付费墙文案是否属于充电专属动态。
 * @param {string} text
 * @returns {boolean}
 */
export function isChargingBlockText(text) {
  return typeof text === 'string' && /充电专属|包月充电|解锁观看/u.test(text);
}

/**
 * 构造分享接口参数。buvid 仅要求非空，服务端不校验设备归属。
 * @param {string} oid 动态/图文 id
 * @param {string} buvid
 * @returns {URLSearchParams}
 */
export function buildShareParams(oid, buvid) {
  return new URLSearchParams({
    buvid,
    build: '7915250',
    platform: 'web',
    share_channel: 'SINA',
    share_mode: '3',
    share_id: DYNAMIC_SHARE_ID,
    oid,
    share_origin: 'dynamic',
  });
}

/**
 * 把分享接口返回的 picture 规范化成可直接展示的原图地址。
 * 头像与站外地址会被丢弃；B 站的 @ 处理后缀会被去掉以取原图。
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeShareImage(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim().replace(/^http:/iu, 'https:');
  if (!raw) return '';
  try {
    const url = new URL(raw.split('@')[0]);
    if (url.protocol !== 'https:' || !imageHost.test(url.hostname)) return '';
    if (url.pathname.includes('/bfs/face/')) return '';
    return url.href;
  } catch {
    return '';
  }
}

/**
 * 从分享接口响应中取出正文、短链和封面图。
 * @param {unknown} value
 * @returns {{ content: string, link: string, image: string } | null}
 */
export function parseShareResult(value) {
  if (!value || typeof value !== 'object') return null;
  const content = typeof value.content === 'string' ? value.content.trim() : '';
  if (!content) return null;
  const link = typeof value.link === 'string' && validLink.test(value.link)
    ? value.link
    : content.match(shortLink)?.[0] || '';
  return { content, link, image: normalizeShareImage(value.picture) };
}

/**
 * 去掉分享文案里的作者前缀和末尾短链，返回适合展示的正文。
 * @param {string} content
 * @returns {{ text: string, link: string }}
 */
export function cleanShareContent(content) {
  const raw = typeof content === 'string' ? content.replace(/\r\n?/gu, '\n').trim() : '';
  if (!raw) return { text: '', link: '' };
  const link = raw.match(shortLink)?.[0] || '';
  const text = raw
    .replace(authorPrefix, '')
    .replace(trailingLink, '')
    .replace(chargingEmote, '[$1]')
    .trim();
  return { text: text || raw, link };
}

/**
 * 把短链格式化为紧凑可读的域名与路径标签（如 b23.tv/AbC123）。
 * @param {string} link
 * @returns {string}
 */
export function formatShareLinkLabel(link) {
  if (typeof link !== 'string' || !link) return '';
  try {
    const url = new URL(link);
    return `${url.hostname}${url.pathname.replace(/\/+$/u, '')}`;
  } catch {
    return '';
  }
}
