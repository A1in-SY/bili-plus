const API_BILI = 'https://api.bilibili.com';
const VIDEO_HOSTS = new Set(['www.bilibili.com', 'bilibili.com', 'm.bilibili.com']);
const VIDEO_PATH_RE = /^\/(?:s\/)?video\/(BV[0-9A-Za-z]+|[aA][vV][1-9]\d*)(?:\/|$)/;
const B23_VIDEO_PATH_RE = /^\/(BV1[0-9A-Za-z]{9}|[aA][vV][1-9]\d*)(?:\/|$)/;
const BVID_RE = /^BV[0-9A-Za-z]+$/;
const SINGLE_LINE_SHARE_RE = /^【([^\n]+)】[ \t]+(https?:\/\/\S+)$/;
const TITLE_ONLY_RE = /^【([^\n]+)】$/;
const BARE_URL_RE = /^https?:\/\/\S+$/;

function normalizeVideoId(rawId) {
  if (!rawId) return '';
  if (rawId.startsWith('BV')) return rawId;
  if (/^[aA][vV][1-9]\d*$/.test(rawId)) return `av${rawId.slice(2)}`;
  return '';
}

export function parseVideoUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!BARE_URL_RE.test(trimmed)) return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    return null;
  }

  const host = url.hostname.toLowerCase();
  let videoId = '';
  if (VIDEO_HOSTS.has(host)) {
    const pathMatch = url.pathname.match(VIDEO_PATH_RE);
    if (pathMatch) {
      videoId = normalizeVideoId(pathMatch[1]);
    } else if (url.pathname.startsWith('/list/')) {
      const queryBvid = url.searchParams.get('bvid') || '';
      if (BVID_RE.test(queryBvid)) videoId = queryBvid;
    }
  } else if (host === 'b23.tv') {
    const pathMatch = url.pathname.match(B23_VIDEO_PATH_RE);
    if (pathMatch) videoId = normalizeVideoId(pathMatch[1]);
  }

  if (!videoId) return null;

  const part = url.searchParams.get('p');
  const time = url.searchParams.get('t');
  return {
    videoId,
    url: trimmed,
    canonicalUrl: `https://www.bilibili.com/video/${videoId}`,
    hasTimestampOrPart: Boolean((part && part !== '1') || (time && time !== '0')),
  };
}

/**
 * 方案 A：仅当整段粘贴文本由纯 B 站视频分享文案或纯视频链接组成时才识别为视频卡。
 * 混排了普通正文或不支持的链接（如番剧、动态、短链 b23.tv/xxxxxxx）时返回空数组，交给原站纯文本粘贴。
 */
export function parsePastedVideoLinks(rawText) {
  if (typeof rawText !== 'string') return [];
  const normalized = rawText.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];

  const lines = normalized.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return [];

  const entries = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];

    const shareMatch = line.match(SINGLE_LINE_SHARE_RE);
    if (shareMatch) {
      const title = shareMatch[1].trim();
      if (!title || /https?:\/\//i.test(title)) return [];
      const parsed = parseVideoUrl(shareMatch[2]);
      if (!parsed) return [];
      entries.push({ ...parsed, fallbackTitle: title, rawText: line });
      continue;
    }

    if (BARE_URL_RE.test(line)) {
      const parsed = parseVideoUrl(line);
      if (!parsed) return [];
      entries.push({ ...parsed, fallbackTitle: '', rawText: line });
      continue;
    }

    const titleOnly = line.match(TITLE_ONLY_RE);
    if (titleOnly && index + 1 < lines.length && BARE_URL_RE.test(lines[index + 1])) {
      const title = titleOnly[1].trim();
      if (!title || /https?:\/\//i.test(title)) return [];
      const nextLine = lines[index + 1];
      const parsed = parseVideoUrl(nextLine);
      if (!parsed) return [];
      entries.push({ ...parsed, fallbackTitle: title, rawText: `${line}\n${nextLine}` });
      index += 1;
      continue;
    }

    return [];
  }

  return entries;
}

export function normalizeCoverUrl(rawCover) {
  if (typeof rawCover !== 'string') return '';
  let url = rawCover.trim();
  if (!url) return '';
  if (url.startsWith('//')) url = `https:${url}`;
  else if (url.startsWith('http://')) url = `https://${url.slice('http://'.length)}`;
  if (!url.startsWith('https://')) return '';
  return url.replace(/@[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9]+)?$/, '');
}

export function buildCoverThumbUrl(cover) {
  const normalized = normalizeCoverUrl(cover);
  if (!normalized) return '';
  try {
    const parsed = new URL(normalized);
    if ((parsed.hostname === 'hdslb.com' || parsed.hostname.endsWith('.hdslb.com')) &&
        !parsed.search && !parsed.pathname.includes('@')) {
      return `${normalized}@240w_150h_1c_1s.webp`;
    }
  } catch {
    return normalized;
  }
  return normalized;
}

export function formatDuration(seconds) {
  const total = Math.floor(Number(seconds) || 0);
  if (!Number.isFinite(total) || total <= 0) return '';
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export async function fetchVideoCardInfo(videoId, { fallbackTitle = '', signal, fetchImpl = fetch } = {}) {
  const query = videoId.startsWith('BV')
    ? `bvid=${encodeURIComponent(videoId)}`
    : `aid=${encodeURIComponent(videoId.slice(2))}`;
  let response;
  try {
    response = await fetchImpl(`${API_BILI}/x/web-interface/view?${query}`, {
      credentials: 'include',
      headers: { Accept: 'application/json, text/plain, */*' },
      signal: signal || AbortSignal.timeout(10000),
    });
  } catch {
    throw new Error('网络异常，无法获取视频信息');
  }
  if (!response.ok) throw new Error(`获取视频信息失败（HTTP ${response.status}）`);

  let json;
  try {
    json = await response.json();
  } catch {
    throw new Error('视频信息响应异常');
  }
  if (json?.code !== 0 || !json.data || typeof json.data !== 'object') {
    throw new Error(json?.message || json?.msg || `视频不可用（${json?.code ?? '未知错误'}）`);
  }

  const data = json.data;
  const aid = Number(data.aid);
  if (!Number.isSafeInteger(aid) || aid <= 0) {
    throw new Error('缺少有效的视频编号');
  }
  const bvid = typeof data.bvid === 'string' && BVID_RE.test(data.bvid)
    ? data.bvid
    : (videoId.startsWith('BV') ? videoId : '');
  const cover = normalizeCoverUrl(data.pic);
  const title = (typeof data.title === 'string' ? data.title.trim() : '') || fallbackTitle || videoId;
  return {
    aid,
    bvid,
    title,
    author: typeof data.owner?.name === 'string' ? data.owner.name.trim() : '',
    cover,
    thumbUrl: buildCoverThumbUrl(cover),
    duration: Number(data.duration) || 0,
    url: `https://www.bilibili.com/video/${bvid || videoId}`,
  };
}
