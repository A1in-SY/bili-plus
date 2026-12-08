import { md5 } from '../subtitle/md5.js';

export const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
  61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
  36, 20, 34, 44, 52,
];

function extractWbiSegment(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    const normalized = url.startsWith('//') ? `https:${url}` : url;
    return new URL(normalized).pathname.split('/').pop()?.match(/^([a-f0-9]{32})\./i)?.[1] || null;
  } catch {
    return null;
  }
}

export function extractWbiKey(imgUrl, subUrl) {
  const keys = [extractWbiSegment(imgUrl), extractWbiSegment(subUrl)];
  if (keys.some((key) => !key)) return '';
  const raw = keys.join('');
  return MIXIN_KEY_ENC_TAB.map((index) => raw[index]).join('').slice(0, 32);
}

export function parseWbiImgUrls(value) {
  if (typeof value !== 'string') return '';
  const urls = value.split('-');
  if (urls.length !== 2) return '';
  return extractWbiKey(urls[0], urls[1]);
}

/**
 * 对参数做 WBI 签名，返回可直接拼到 URL 后的查询串。
 * @param {Record<string, string|number>} params
 * @param {string} mixinKey
 * @param {number} [nowSeconds] 仅用于测试时固定时间戳
 * @returns {string}
 */
export function encWbi(params, mixinKey, nowSeconds) {
  const wts = nowSeconds || Math.round(Date.now() / 1000);
  const merged = Object.assign({}, params, { wts });
  const query = Object.keys(merged)
    .sort()
    .map((key) => {
      const value = String(merged[key]).replace(/[!'()*]/g, '');
      return `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
    })
    .join('&');
  return `${query}&w_rid=${md5(query + mixinKey)}`;
}
