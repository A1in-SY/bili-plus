import { getVideoMetadata } from './web-api.js';

export function getVideoId() {
  return location.pathname.match(/^\/video\/(BV[\da-zA-Z]+|av\d+)(?:\/|$)/)?.[1] || '';
}

function cleanTitle(title) {
  return typeof title === 'string' ? title.replace(/_哔哩哔哩.*$/, '').trim() : '';
}

function sliceJsonObject(source, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let position = start; position < source.length; position += 1) {
    const char = source[position];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, position + 1);
    }
  }
  return '';
}

function readInitialVideo(videoId) {
  for (const script of document.querySelectorAll('script:not([src])')) {
    const source = script.textContent || '';
    const assignment = /\bwindow\s*\.\s*__INITIAL_STATE__\s*=\s*(?=\{)/.exec(source);
    if (!assignment) continue;
    try {
      const data = JSON.parse(sliceJsonObject(source, assignment.index + assignment[0].length)).videoData;
      if (data && (data.bvid === videoId || `av${data.aid}` === videoId)) return data;
    } catch {
      // The inline state may be absent or use a different format.
    }
  }
  return null;
}

function formatVideoInfo(videoId, metadata) {
  const title = cleanTitle(metadata?.title) || cleanTitle(document.querySelector('h1.video-title')?.textContent
    || document.querySelector('meta[property="og:title"]')?.content || document.title);
  const bvid = /^BV[\da-zA-Z]+$/.test(metadata?.bvid || '') ? metadata.bvid : '';
  const aid = Number(metadata?.aid);
  return {
    title,
    url: `https://www.bilibili.com/video/${bvid || videoId}`,
    aid: Number.isSafeInteger(aid) && aid > 0 ? aid : null,
    bvid,
    cover: typeof metadata?.pic === 'string'
      ? metadata.pic.replace(/^\/\//, 'https://').replace(/@[a-zA-Z0-9_]+$/, '') : '',
    author: metadata?.owner?.name || '',
  };
}

export async function readVideoInfo(videoId, cardMode, signal) {
  const local = formatVideoInfo(videoId, readInitialVideo(videoId));
  if (!cardMode || local.aid) return local;
  try {
    const metadata = await getVideoMetadata(videoId, signal);
    return metadata ? formatVideoInfo(videoId, metadata) : local;
  } catch {
    return local;
  }
}
