import { getAuth, readCookie } from '../shared/auth.js';
import { getSettings, request } from '../shared/client.js';
import { createLogger } from '../shared/logger.js';
import { encWbi, extractWbiKey, parseWbiImgUrls } from '../shared/wbi.js';
import { fetchVideoCardInfo, formatDuration, parsePastedVideoLinks } from './video-link.js';

export const IMAGE_TRAY_SELECTOR = '[data-bili-im-plus-image-tray="true"]';
export const IMAGE_LIGHTBOX_SELECTOR = '[data-bili-im-plus-image-lightbox="true"]';
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_GIF_BYTES = 1 * 1024 * 1024;
export const MAX_QUEUED_IMAGES = 9;
export const ALLOWED_IMAGE_TYPES = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
});

const API_BILI = 'https://api.bilibili.com';
const API_IM = 'https://api.vc.bilibili.com';
const WBI_TTL_MS = 30 * 60 * 1000;
const VIDEO_CACHE_TTL_MS = 5 * 60 * 1000;
const SEND_INTERVAL_MS = 180;
const logger = createLogger('私信附件');

const sleep = (delay) => new Promise((resolve) => window.setTimeout(resolve, delay));

export function parseWhisperHashUid(hash = '') {
  const match = String(hash || '').match(/^#\/whisper\/mid([1-9]\d*)(?:\/|\?|$)/);
  return match ? match[1] : '';
}

export function parseContactRowUid(dataId = '') {
  const match = String(dataId || '').match(/^contact_([1-9]\d*)$/);
  return match ? match[1] : '';
}

export function validatePastedImage(file, fallbackMime = '') {
  if (!file) return { ok: false, error: '未读取到图片内容' };
  const mime = String(file.type || fallbackMime || '').toLowerCase();
  const imageType = ALLOWED_IMAGE_TYPES[mime];
  if (!imageType) {
    return { ok: false, error: '仅支持粘贴 PNG、JPEG 或 GIF 图片' };
  }
  const size = Number(file.size) || 0;
  if (size <= 0) {
    return { ok: false, error: '图片内容为空，无法发送' };
  }
  if (imageType === 'gif' && size > MAX_GIF_BYTES) {
    return { ok: false, error: '暂不支持超过 1 MiB 的 GIF 图片' };
  }
  if (size > MAX_IMAGE_BYTES) {
    return { ok: false, error: '图片超过 20 MiB，无法发送' };
  }
  return { ok: true, imageType };
}

export function formatByteSize(bytes) {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) {
    const kb = value / 1024;
    return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

export function extractPastedImages(clipboardData) {
  if (!clipboardData) return [];
  const images = [];
  const items = clipboardData.items ? Array.from(clipboardData.items) : [];
  for (const item of items) {
    if (item?.kind !== 'file') continue;
    const itemType = String(item.type || '').toLowerCase();
    const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
    if (!file) continue;
    const mime = String(file.type || itemType).toLowerCase();
    if (mime.startsWith('image/')) images.push({ file, mime });
  }
  if (images.length) return images;
  const files = clipboardData.files ? Array.from(clipboardData.files) : [];
  return files
    .map((file) => ({ file, mime: String(file?.type || '').toLowerCase() }))
    .filter(({ file, mime }) => Boolean(file) && mime.startsWith('image/'));
}

export const imagePasteStyles = `
  [data-bili-im-plus-image-footer="true"] {
    height: auto !important;
    min-height: 162px;
  }
  [data-bili-im-plus-image-box="true"] {
    display: flex !important;
    flex-direction: column !important;
    height: auto !important;
  }
  [data-bili-im-plus-image-box="true"] [class*="_MessageSendBox__Textarea_"] {
    height: auto !important;
    min-height: 64px;
    flex: 0 0 auto;
  }
  [data-bili-im-plus-image-box="true"] [class*="_MessageSendBox__Textarea_"] .brt-root,
  [data-bili-im-plus-image-box="true"] [class*="_MessageSendBox__Textarea_"] .brt-editor {
    height: auto !important;
    min-height: 52px;
    max-height: 140px;
    overflow-y: auto;
  }
  [data-bili-im-plus-has-images="true"] [class*="_MessageSendBox__SendBtn_"][class*="_IsDisabled_"] {
    background-color: var(--brand_blue, #00aeec) !important;
    border-color: var(--brand_blue, #00aeec) !important;
    color: var(--text_white, #fff) !important;
    cursor: pointer !important;
  }
  [data-bili-im-plus-images-sending="true"] [class*="_MessageSendBox__SendBtn_"] {
    opacity: .6 !important;
    cursor: wait !important;
  }
  .bili-im-plus-image-tray {
    box-sizing: border-box;
    padding: 0 16px 10px;
    border-bottom: 1px solid var(--line_regular, #e3e5e7);
    margin-bottom: 6px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  html.bili_dark .bili-im-plus-image-tray {
    border-bottom-color: var(--line_regular, #32353b);
  }
  .bili-im-plus-image-list {
    display: flex;
    align-items: center;
    gap: 12px;
    overflow-x: auto;
    padding: 8px 8px 0 0;
    scrollbar-width: thin;
  }
  .bili-im-plus-image-item {
    position: relative;
    flex: 0 0 auto;
    width: 60px;
    height: 60px;
  }
  .bili-im-plus-image-frame {
    position: relative;
    display: block;
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    padding: 0;
    border-radius: 10px;
    border: 1px solid var(--line_regular, #dcdfe6);
    background-color: #f6f7f8;
    background-image:
      linear-gradient(45deg, #eceef0 25%, transparent 25%),
      linear-gradient(-45deg, #eceef0 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #eceef0 75%),
      linear-gradient(-45deg, transparent 75%, #eceef0 75%);
    background-size: 12px 12px;
    background-position: 0 0, 0 6px, 6px -6px, -6px 0;
    overflow: hidden;
    cursor: zoom-in;
    transition: border-color .15s, box-shadow .15s;
  }
  .bili-im-plus-image-frame:hover {
    border-color: var(--brand_blue, #00aeec);
  }
  .bili-im-plus-image-frame:focus-visible {
    outline: 2px solid var(--brand_blue, #00aeec);
    outline-offset: 2px;
  }
  html.bili_dark .bili-im-plus-image-frame {
    border-color: var(--line_regular, #3d4048);
    background-color: #1b1d21;
    background-image:
      linear-gradient(45deg, #25282e 25%, transparent 25%),
      linear-gradient(-45deg, #25282e 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #25282e 75%),
      linear-gradient(-45deg, transparent 75%, #25282e 75%);
  }
  .bili-im-plus-image-item[data-status="failed"] .bili-im-plus-image-frame {
    border-color: #ef4444;
    box-shadow: 0 0 0 1px rgba(239, 68, 68, .25);
  }
  .bili-im-plus-image-thumb {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    user-select: none;
    pointer-events: none;
  }
  .bili-im-plus-image-remove {
    position: absolute;
    top: -7px;
    right: -7px;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 1.5px solid rgba(255, 255, 255, .28);
    border-radius: 50%;
    background: rgba(34, 37, 42, .88);
    color: #fff;
    cursor: pointer;
    box-shadow: 0 2px 6px rgba(0, 0, 0, .28);
    transition: background .15s, transform .12s;
  }
  .bili-im-plus-image-remove:hover:not(:disabled) {
    background: rgba(20, 22, 26, .98);
    transform: scale(1.06);
  }
  .bili-im-plus-image-remove:disabled {
    display: none;
  }
  .bili-im-plus-image-remove svg {
    width: 11px;
    height: 11px;
    display: block;
  }
  .bili-im-plus-image-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(18, 20, 24, .58);
    color: #fff;
    font-size: 11px;
    font-weight: 500;
    text-align: center;
    padding: 2px;
  }
  .bili-im-plus-image-item[data-status="failed"] .bili-im-plus-image-overlay {
    background: rgba(185, 28, 28, .72);
  }
  .bili-im-plus-video-item {
    position: relative;
    flex: 0 0 auto;
    width: 248px;
    height: 60px;
  }
  .bili-im-plus-video-card {
    box-sizing: border-box;
    display: flex;
    align-items: stretch;
    width: 100%;
    height: 100%;
    border-radius: 10px;
    border: 1px solid var(--line_regular, #dcdfe6);
    background: var(--bg1, #fff);
    overflow: hidden;
    transition: border-color .15s, box-shadow .15s;
  }
  .bili-im-plus-video-card:hover {
    border-color: var(--brand_blue, #00aeec);
  }
  html.bili_dark .bili-im-plus-video-card {
    border-color: var(--line_regular, #3d4048);
    background: #202329;
  }
  .bili-im-plus-video-item[data-status="failed"] .bili-im-plus-video-card,
  .bili-im-plus-video-item[data-status="resolve-failed"] .bili-im-plus-video-card {
    border-color: #ef4444;
    box-shadow: 0 0 0 1px rgba(239, 68, 68, .25);
  }
  .bili-im-plus-video-item[data-status="failed"] .bili-im-plus-image-overlay,
  .bili-im-plus-video-item[data-status="resolve-failed"] .bili-im-plus-image-overlay {
    background: rgba(185, 28, 28, .72);
  }
  .bili-im-plus-video-cover {
    position: relative;
    flex: 0 0 88px;
    width: 88px;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #eef0f3;
    color: #9499a0;
    overflow: hidden;
    text-decoration: none;
  }
  html.bili_dark .bili-im-plus-video-cover {
    background: #2b2f38;
    color: #7c828d;
  }
  .bili-im-plus-video-item[data-status="resolving"] .bili-im-plus-video-cover {
    animation: bili-im-plus-video-pulse 1.3s ease-in-out infinite;
  }
  @keyframes bili-im-plus-video-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: .55; }
  }
  .bili-im-plus-video-cover-img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
    user-select: none;
  }
  .bili-im-plus-video-cover-icon {
    width: 22px;
    height: 22px;
    display: block;
  }
  .bili-im-plus-video-badge {
    position: absolute;
    right: 4px;
    bottom: 4px;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 1px 4px;
    border-radius: 4px;
    background: rgba(18, 20, 24, .74);
    color: #fff;
    font-size: 10px;
    line-height: 1.3;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }
  .bili-im-plus-video-badge svg {
    width: 8px;
    height: 8px;
    display: block;
  }
  .bili-im-plus-video-body {
    flex: 1;
    min-width: 0;
    padding: 7px 14px 6px 9px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 2px;
  }
  .bili-im-plus-video-title {
    display: block;
    color: var(--text1, #18191c);
    font-size: 12px;
    font-weight: 500;
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-decoration: none;
  }
  .bili-im-plus-video-title:hover {
    color: var(--brand_blue, #00aeec);
  }
  html.bili_dark .bili-im-plus-video-title {
    color: var(--text1, #e5e7eb);
  }
  .bili-im-plus-video-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
  }
  .bili-im-plus-video-meta {
    flex: 1;
    min-width: 0;
    color: var(--text3, #6d737a);
    font-size: 11px;
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  html.bili_dark .bili-im-plus-video-meta {
    color: var(--text2, #9aa0a9);
  }
  .bili-im-plus-video-item[data-status="failed"] .bili-im-plus-video-meta,
  .bili-im-plus-video-item[data-status="resolve-failed"] .bili-im-plus-video-meta {
    color: #dc2626;
  }
  html.bili_dark .bili-im-plus-video-item[data-status="failed"] .bili-im-plus-video-meta,
  html.bili_dark .bili-im-plus-video-item[data-status="resolve-failed"] .bili-im-plus-video-meta {
    color: #fca5a5;
  }
  .bili-im-plus-image-error {
    margin-top: 8px;
    padding: 5px 8px;
    border-radius: 6px;
    background: #fef2f2;
    border: 1px solid #fecaca;
    color: #b91c1c;
    font-size: 11.5px;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }
  html.bili_dark .bili-im-plus-image-error {
    background: rgba(239, 68, 68, .14);
    border-color: rgba(248, 113, 113, .35);
    color: #fca5a5;
  }
  .bili-im-plus-lightbox {
    position: fixed;
    inset: 0;
    z-index: 2147483645;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 28px 64px;
    box-sizing: border-box;
    background: rgba(15, 17, 21, .84);
    backdrop-filter: blur(4px);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .bili-im-plus-lightbox-stage {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    max-width: 100%;
    max-height: calc(100vh - 108px);
    border-radius: 8px;
    overflow: hidden;
    background-color: #202329;
    background-image:
      linear-gradient(45deg, #2a2e36 25%, transparent 25%),
      linear-gradient(-45deg, #2a2e36 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #2a2e36 75%),
      linear-gradient(-45deg, transparent 75%, #2a2e36 75%);
    background-size: 16px 16px;
    background-position: 0 0, 0 8px, 8px -8px, -8px 0;
    box-shadow: 0 20px 54px rgba(0, 0, 0, .5);
  }
  .bili-im-plus-lightbox-img {
    display: block;
    max-width: min(90vw, 1200px);
    max-height: calc(100vh - 108px);
    width: auto;
    height: auto;
    object-fit: contain;
    user-select: none;
  }
  .bili-im-plus-lightbox-meta {
    padding: 5px 12px;
    border-radius: 999px;
    background: rgba(24, 26, 31, .86);
    border: 1px solid rgba(255, 255, 255, .14);
    color: rgba(255, 255, 255, .92);
    font-size: 12px;
    line-height: 1.4;
    font-variant-numeric: tabular-nums;
  }
  .bili-im-plus-lightbox-btn {
    position: fixed;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 38px;
    height: 38px;
    padding: 0;
    border: 1px solid rgba(255, 255, 255, .18);
    border-radius: 50%;
    background: rgba(24, 26, 31, .76);
    color: #fff;
    cursor: pointer;
    transition: background .15s, transform .12s;
  }
  .bili-im-plus-lightbox-btn[hidden] {
    display: none;
  }
  .bili-im-plus-lightbox-btn:hover {
    background: rgba(38, 42, 50, .96);
    transform: scale(1.05);
  }
  .bili-im-plus-lightbox-btn svg {
    width: 18px;
    height: 18px;
    display: block;
  }
  .bili-im-plus-lightbox-close {
    top: 20px;
    right: 22px;
  }
  .bili-im-plus-lightbox-prev {
    left: 20px;
    top: 50%;
    transform: translateY(-50%);
  }
  .bili-im-plus-lightbox-prev:hover {
    transform: translateY(-50%) scale(1.05);
  }
  .bili-im-plus-lightbox-next {
    right: 20px;
    top: 50%;
    transform: translateY(-50%);
  }
  .bili-im-plus-lightbox-next:hover {
    transform: translateY(-50%) scale(1.05);
  }
`;

export function createImagePaste({
  findEditor,
  isVisible,
  classNameOf,
  cleanText,
  showNotice,
  imageEnabled = true,
  videoCardEnabled = true,
}) {
  let nextId = 1;
  let draft = null; // { recipient, senderUid, items: [], sending: false, error: '' }
  let lightbox = null; // { itemId, element, img, meta, prevBtn, nextBtn }
  let activeFileInput = null;
  let wbiCache = { key: '', expire: 0 };
  const features = {
    image: Boolean(imageEnabled),
    videoCard: Boolean(videoCardEnabled),
  };
  let bindingState = { uid: '', bound: false, loaded: false };
  let bindingTask = null;
  const videoCache = new Map(); // videoId -> { info, expire }

  function imageItems() {
    return (draft?.items || []).filter((item) => item.kind === 'image');
  }

  function setBindingState(uid, state) {
    bindingState = {
      uid: String(uid || ''),
      bound: Boolean(state?.bound),
      loaded: true,
    };
    return { ...bindingState };
  }

  async function refreshBindingState() {
    const auth = getAuth();
    if (!auth) {
      return setBindingState('', { bound: false });
    }
    if (bindingTask && bindingTask.uid === auth.uid) {
      return bindingTask.promise;
    }
    const uid = auth.uid;
    const promise = request('share.state', { uid })
      .then((state) => {
        if (getAuth()?.uid === uid) return setBindingState(uid, state);
        return { ...bindingState };
      })
      .catch((error) => {
        logger.warn('读取视频卡片绑定状态失败', error);
        return { ...bindingState };
      })
      .finally(() => {
        if (bindingTask?.promise === promise) bindingTask = null;
      });
    bindingTask = { uid, promise };
    return promise;
  }

  function setFeatures({ image, videoCard } = {}) {
    if (typeof image === 'boolean') features.image = image;
    if (typeof videoCard === 'boolean') {
      const enabledNow = videoCard && !features.videoCard;
      features.videoCard = videoCard;
      if (enabledNow) void refreshBindingState();
    }
  }

  async function refreshFeatureState() {
    try {
      const latest = await getSettings();
      if (latest) {
        setFeatures({
          image: latest.imImageEnabled,
          videoCard: latest.imVideoCardEnabled,
        });
      }
    } catch {
      // Keep cached feature flags when background is briefly unavailable.
    }
    if (features.videoCard) {
      await refreshBindingState();
    }
  }

  function isActiveContactRow(element) {
    if (!(element instanceof Element) || !isVisible(element)) return false;
    const cls = classNameOf(element);
    return /(?:^|\s)_SessionItemIsActive_[a-z0-9]+_\d+(?:\s|$)/.test(cls) ||
      element.getAttribute('aria-selected') === 'true' ||
      element.getAttribute('aria-current') === 'true';
  }

  function extractContactName(row, uid) {
    const nameNode = row.querySelector('[class*="_SessionItem__Name_"]');
    const direct = cleanText(nameNode?.textContent);
    if (direct) return direct;
    const titleNode = row.querySelector('[class*="_SessionItem__Title_"]');
    if (titleNode) {
      const clone = titleNode.cloneNode(true);
      clone.querySelectorAll('[class*="_SessionItem__Tag_"]').forEach((tag) => tag.remove());
      const text = cleanText(clone.textContent);
      if (text) return text;
    }
    return `UID ${uid}`;
  }

  function resolveRecipient() {
    const hashUid = parseWhisperHashUid(location.hash);
    if (!hashUid) return { ok: false, reason: 'not-whisper' };
    const activeRows = Array.from(document.querySelectorAll('[data-id^="contact_"]'))
      .filter(isActiveContactRow);
    if (activeRows.length !== 1) return { ok: false, reason: 'mismatch' };
    const contactUid = parseContactRowUid(activeRows[0].getAttribute('data-id'));
    if (!contactUid || contactUid !== hashUid) return { ok: false, reason: 'mismatch' };
    return {
      ok: true,
      uid: hashUid,
      name: extractContactName(activeRows[0], hashUid),
    };
  }

  function readDevId(uid) {
    try {
      const stored = localStorage.getItem(`im_deviceid_${uid}`);
      if (stored && /^[0-9a-f-]{8,64}$/i.test(stored)) return stored;
    } catch {
      // Ignore storage access errors.
    }
    return crypto.randomUUID().toUpperCase();
  }

  async function getWbiMixinKey(refresh = false) {
    if (!refresh && wbiCache.key && Date.now() < wbiCache.expire) {
      return wbiCache.key;
    }
    if (!refresh) {
      try {
        const localKey = parseWbiImgUrls(localStorage.getItem('wbi_img_urls'));
        if (localKey) {
          wbiCache = { key: localKey, expire: Date.now() + WBI_TTL_MS };
          return localKey;
        }
      } catch {
        // Ignore storage access errors.
      }
    }
    const response = await fetch(`${API_BILI}/x/web-interface/nav`, {
      credentials: 'include',
      headers: { Accept: 'application/json, text/plain, */*' },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`获取签名失败（HTTP ${response.status}）`);
    const json = await response.json();
    const img = json?.data?.wbi_img;
    const key = extractWbiKey(img?.img_url, img?.sub_url);
    if (!key) throw new Error('无法获取 WBI 签名密钥');
    wbiCache = { key, expire: Date.now() + WBI_TTL_MS };
    return key;
  }

  async function uploadImage(file, imageType, auth) {
    const form = new FormData();
    form.append('file_up', file);
    form.append('biz', 'im');
    form.append('csrf', auth.csrf);
    let response;
    try {
      response = await fetch(`${API_BILI}/x/dynamic/feed/draw/upload_bfs`, {
        method: 'POST',
        credentials: 'include',
        body: form,
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new Error('图片上传网络异常，请重试');
    }
    if (!response.ok) throw new Error(`图片上传失败（HTTP ${response.status}）`);
    let json;
    try {
      json = await response.json();
    } catch {
      throw new Error('图片上传响应异常，请重试');
    }
    if (json?.code !== 0 || typeof json?.data?.image_url !== 'string' || !json.data.image_url) {
      throw new Error(json?.message || json?.msg || `图片上传失败（${json?.code ?? '未知错误'}）`);
    }
    return {
      url: json.data.image_url,
      width: Number(json.data.image_width) || 0,
      height: Number(json.data.image_height) || 0,
      size: typeof json.data.img_size === 'number' ? json.data.img_size : Math.round(file.size / 1024),
      imageType,
    };
  }

  async function sendImageMessage(auth, receiverUid, uploaded) {
    let mixinKey;
    try {
      mixinKey = await getWbiMixinKey();
    } catch (error) {
      return { success: false, uncertain: false, error: error.message || '获取签名失败，请重试' };
    }
    const devId = readDevId(auth.uid);
    const query = encWbi({
      w_sender_uid: auth.uid,
      w_receiver_id: receiverUid,
      w_dev_id: devId,
    }, mixinKey);
    const content = JSON.stringify({
      url: uploaded.url,
      width: uploaded.width,
      height: uploaded.height,
      imageType: uploaded.imageType,
      size: uploaded.size,
      original: 1,
    });
    const body = new URLSearchParams({
      'msg[sender_uid]': auth.uid,
      'msg[receiver_id]': receiverUid,
      'msg[receiver_type]': '1',
      'msg[msg_type]': '2',
      'msg[msg_status]': '0',
      'msg[dev_id]': devId,
      'msg[timestamp]': String(Math.floor(Date.now() / 1000)),
      'msg[new_face_version]': '0',
      'msg[content]': content,
      from_firework: '0',
      build: '0',
      mobi_app: 'web',
      csrf_token: auth.csrf,
      csrf: auth.csrf,
    });
    try {
      const response = await fetch(`${API_IM}/web_im/v1/web_im/send_msg?${query}`, {
        method: 'POST',
        credentials: 'include',
        body,
        signal: AbortSignal.timeout(15000),
      });
      if (response.status >= 500) {
        return { success: false, uncertain: true, error: '投递结果未知，请查看会话确认，避免重复发送' };
      }
      const json = await response.json();
      if (json?.code === 0) return { success: true };
      if (typeof json?.code === 'number') {
        if (json.code === -403) wbiCache = { key: '', expire: 0 };
        return { success: false, uncertain: false, error: json.message || json.msg || `发送失败（${json.code}）` };
      }
      return { success: false, uncertain: true, error: '投递结果未知，请查看会话确认，避免重复发送' };
    } catch {
      return { success: false, uncertain: true, error: '投递结果未知，请查看会话确认，避免重复发送' };
    }
  }

  async function sendVideoCardMessage(auth, receiverUid, videoInfo, buvid, ticket) {
    try {
      const result = await request('share.sendCard', {
        uid: auth.uid,
        receiverId: receiverUid,
        videoInfo: {
          aid: videoInfo.aid,
          title: videoInfo.title,
          author: videoInfo.author,
          cover: videoInfo.cover,
        },
        buvid,
        ticket,
      });
      if (result?.success) return { success: true };
      if (result?.authError) {
        return {
          success: false,
          authError: true,
          uncertain: false,
          error: result.error || '视频卡片绑定已失效，请点击工具栏 Bili Plus 图标重新扫码绑定',
        };
      }
      if (result?.uncertain) {
        return {
          success: false,
          uncertain: true,
          error: result.error || '投递结果未知，请查看会话确认，避免重复发送',
        };
      }
      return {
        success: false,
        uncertain: false,
        error: result?.error || '视频卡片发送失败，请重试',
      };
    } catch {
      return {
        success: false,
        uncertain: true,
        error: '无法确认视频卡片发送结果，请查看会话确认，避免重复发送',
      };
    }
  }

  function disposeItem(item) {
    if (!item) return;
    if (item.controller) {
      item.controller.abort();
      item.controller = null;
    }
    if (!item.objectUrl) return;
    try { URL.revokeObjectURL(item.objectUrl); } catch { /* ignore */ }
    item.objectUrl = '';
  }

  function clearHostMarkers() {
    document.querySelectorAll(IMAGE_TRAY_SELECTOR).forEach((node) => node.remove());
    document.querySelectorAll('[data-bili-im-plus-has-images]').forEach((node) => {
      delete node.dataset.biliImPlusHasImages;
    });
    document.querySelectorAll('[data-bili-im-plus-image-box]').forEach((node) => {
      delete node.dataset.biliImPlusImageBox;
    });
    document.querySelectorAll('[data-bili-im-plus-images-sending]').forEach((node) => {
      delete node.dataset.biliImPlusImagesSending;
    });
    document.querySelectorAll('[data-bili-im-plus-image-footer]').forEach((node) => {
      delete node.dataset.biliImPlusImageFooter;
    });
  }

  function findMessageSendBox(editor) {
    let current = editor?.parentElement;
    while (current && current !== document.documentElement) {
      if (/(?:^|\s)_MessageSendBox_[a-z0-9]+_\d+(?:\s|$)/.test(classNameOf(current))) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  function trayMountFor(editor) {
    const sendBox = findMessageSendBox(editor);
    if (sendBox) {
      const textarea = sendBox.querySelector('[class*="_MessageSendBox__Textarea_"]') ||
        editor.closest('.brt-root') || editor;
      if (textarea.parentElement === sendBox) {
        return {
          container: sendBox,
          before: textarea,
          box: sendBox,
          isSendBox: true,
          footer: sendBox.parentElement,
        };
      }
    }
    const composer = editor.closest('.composer');
    if (composer) {
      const textarea = composer.querySelector('.textarea') || editor.closest('.brt-root') || editor;
      if (textarea.parentElement === composer) {
        return {
          container: composer,
          before: textarea,
          box: composer,
          isSendBox: false,
          footer: null,
        };
      }
    }
    const richTextRoot = editor.closest('.brt-root');
    if (richTextRoot?.parentElement) {
      return {
        container: richTextRoot.parentElement,
        before: richTextRoot,
        box: richTextRoot.parentElement,
        isSendBox: false,
        footer: null,
      };
    }
    return editor.parentElement
      ? { container: editor.parentElement, before: editor, box: editor.parentElement, isSendBox: false, footer: null }
      : null;
  }

  function closeLightbox() {
    if (!lightbox) return;
    lightbox.element?.remove();
    lightbox = null;
  }

  function updateLightboxView() {
    if (!lightbox) return;
    const items = imageItems();
    const index = items.findIndex((item) => item.id === lightbox.itemId);
    if (index < 0) {
      closeLightbox();
      return;
    }
    const item = items[index];
    const updateMeta = () => {
      if (!lightbox || lightbox.itemId !== item.id) return;
      const parts = [];
      if (items.length > 1) parts.push(`${index + 1} / ${items.length}`);
      parts.push(item.imageType.toUpperCase());
      if (lightbox.img.naturalWidth && lightbox.img.naturalHeight) {
        parts.push(`${lightbox.img.naturalWidth}×${lightbox.img.naturalHeight}`);
      }
      parts.push(formatByteSize(item.file.size));
      lightbox.meta.textContent = parts.join(' · ');
    };
    lightbox.img.onload = updateMeta;
    lightbox.img.src = item.objectUrl;
    lightbox.img.alt = `原图预览 ${index + 1}`;
    updateMeta();
    const multi = items.length > 1;
    lightbox.prevBtn.hidden = !multi;
    lightbox.nextBtn.hidden = !multi;
  }

  function stepLightbox(delta) {
    const items = imageItems();
    if (!lightbox || !items.length) return;
    const index = items.findIndex((item) => item.id === lightbox.itemId);
    if (index < 0) {
      closeLightbox();
      return;
    }
    const nextIndex = (index + delta + items.length) % items.length;
    lightbox.itemId = items[nextIndex].id;
    updateLightboxView();
  }

  function openLightbox(itemId) {
    if (!imageItems().some((item) => item.id === itemId)) return;
    if (lightbox) {
      lightbox.itemId = itemId;
      updateLightboxView();
      return;
    }
    const element = document.createElement('div');
    element.className = 'bili-im-plus-lightbox';
    element.dataset.biliImPlusImageLightbox = 'true';
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-modal', 'true');
    element.setAttribute('aria-label', '原图预览');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'bili-im-plus-lightbox-btn bili-im-plus-lightbox-close';
    closeBtn.dataset.biliImPlusLightboxClose = 'true';
    closeBtn.title = '关闭';
    closeBtn.setAttribute('aria-label', '关闭大图');
    closeBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4L12 12M12 4L4 12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'bili-im-plus-lightbox-btn bili-im-plus-lightbox-prev';
    prevBtn.dataset.biliImPlusLightboxPrev = 'true';
    prevBtn.title = '上一张';
    prevBtn.setAttribute('aria-label', '上一张');
    prevBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3.5L5.5 8L10 12.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'bili-im-plus-lightbox-btn bili-im-plus-lightbox-next';
    nextBtn.dataset.biliImPlusLightboxNext = 'true';
    nextBtn.title = '下一张';
    nextBtn.setAttribute('aria-label', '下一张');
    nextBtn.innerHTML = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3.5L10.5 8L6 12.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    const stage = document.createElement('div');
    stage.className = 'bili-im-plus-lightbox-stage';
    const img = document.createElement('img');
    img.className = 'bili-im-plus-lightbox-img';
    stage.append(img);

    const meta = document.createElement('div');
    meta.className = 'bili-im-plus-lightbox-meta';

    element.append(closeBtn, prevBtn, nextBtn, stage, meta);
    element.addEventListener('click', (event) => {
      if (event.target === element) closeLightbox();
    });
    closeBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      closeLightbox();
    });
    prevBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      stepLightbox(-1);
    });
    nextBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      stepLightbox(1);
    });

    document.body.append(element);
    lightbox = { itemId, element, img, meta, prevBtn, nextBtn };
    updateLightboxView();
    closeBtn.focus();
  }

  function clearDraft(focusEditor = false) {
    closeLightbox();
    if (draft) {
      draft.items.forEach(disposeItem);
      draft = null;
    }
    clearHostMarkers();
    if (focusEditor) findEditor()?.focus();
  }

  function refreshDraftError(targetDraft = draft) {
    if (!targetDraft) return;
    if (!targetDraft.items.some((item) => item.status === 'failed' || item.status === 'resolve-failed')) {
      targetDraft.error = '';
    }
  }

  function removeItemById(id, focusEditor = true) {
    if (!draft || draft.sending) return;
    const index = draft.items.findIndex((item) => item.id === id);
    if (index < 0) return;
    const [removed] = draft.items.splice(index, 1);
    disposeItem(removed);
    if (!draft.items.length) {
      clearDraft(focusEditor);
      return;
    }
    refreshDraftError(draft);
    renderTray();
    if (focusEditor) findEditor()?.focus();
  }

  function renderImageItem(item) {
    const card = document.createElement('div');
    card.className = 'bili-im-plus-image-item';
    card.dataset.imageId = String(item.id);
    card.dataset.attachmentId = String(item.id);
    card.dataset.status = item.status;
    const meta = `${item.imageType.toUpperCase()} · ${formatByteSize(item.file.size)}`;
    card.title = item.error ? `${meta} · ${item.error}` : meta;

    const frame = document.createElement('button');
    frame.type = 'button';
    frame.className = 'bili-im-plus-image-frame';
    frame.dataset.biliImPlusImageOpen = String(item.id);
    frame.setAttribute('aria-label', '查看原图');
    const thumb = document.createElement('img');
    thumb.className = 'bili-im-plus-image-thumb';
    thumb.src = item.objectUrl;
    thumb.alt = `待发送图片 ${item.imageType.toUpperCase()}`;
    frame.append(thumb);
    frame.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openLightbox(item.id);
    });

    if (item.status === 'uploading' || item.status === 'sending' || item.status === 'failed') {
      const overlay = document.createElement('div');
      overlay.className = 'bili-im-plus-image-overlay';
      if (item.status === 'uploading') overlay.textContent = '上传中';
      else if (item.status === 'sending') overlay.textContent = '发送中';
      else overlay.textContent = '失败';
      frame.append(overlay);
    }

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'bili-im-plus-image-remove';
    removeBtn.dataset.biliImPlusImageRemove = String(item.id);
    removeBtn.title = '移除图片';
    removeBtn.setAttribute('aria-label', '移除图片');
    removeBtn.disabled = draft.sending;
    removeBtn.innerHTML = '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    removeBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      removeItemById(item.id);
    });

    card.append(frame, removeBtn);
    return card;
  }

  function renderVideoItem(item) {
    const wrapper = document.createElement('div');
    wrapper.className = 'bili-im-plus-video-item';
    wrapper.dataset.videoId = item.videoId;
    wrapper.dataset.attachmentId = String(item.id);
    wrapper.dataset.status = item.status;

    const titleText = item.videoInfo?.title || item.fallbackTitle || item.videoId;
    const authorText = item.videoInfo?.author || '';
    const href = item.videoInfo?.url || item.canonicalUrl;
    if (item.error) {
      wrapper.title = `${titleText} · ${item.error}`;
    } else if (item.hasTimestampOrPart) {
      wrapper.title = `${titleText}（视频卡片不含分P/空降时间）`;
    } else {
      wrapper.title = authorText ? `${titleText} · ${authorText}` : titleText;
    }

    const card = document.createElement('div');
    card.className = 'bili-im-plus-video-card';

    const cover = document.createElement('a');
    cover.className = 'bili-im-plus-video-cover';
    cover.href = href;
    cover.target = '_blank';
    cover.rel = 'noopener noreferrer';
    cover.setAttribute('aria-label', `打开视频：${titleText}`);

    if (item.videoInfo?.thumbUrl) {
      const img = document.createElement('img');
      img.className = 'bili-im-plus-video-cover-img';
      img.src = item.videoInfo.thumbUrl;
      img.referrerPolicy = 'no-referrer';
      img.alt = '';
      cover.append(img);
    } else {
      cover.innerHTML = '<svg class="bili-im-plus-video-cover-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3" stroke="currentColor" stroke-width="1.6"/><path d="M10 9.2L15.2 12L10 14.8V9.2Z" fill="currentColor"/></svg>';
    }

    if (item.status === 'sending' || item.status === 'failed' || item.status === 'resolve-failed') {
      const overlay = document.createElement('div');
      overlay.className = 'bili-im-plus-image-overlay';
      overlay.textContent = item.status === 'sending' ? '发送中' : '失败';
      cover.append(overlay);
    } else {
      const badge = document.createElement('span');
      badge.className = 'bili-im-plus-video-badge';
      const durationText = formatDuration(item.videoInfo?.duration);
      badge.innerHTML = '<svg viewBox="0 0 10 10" fill="none" aria-hidden="true"><path d="M2.2 1.6L8.4 5L2.2 8.4V1.6Z" fill="currentColor"/></svg>';
      badge.append(durationText || '视频');
      cover.append(badge);
    }

    const body = document.createElement('div');
    body.className = 'bili-im-plus-video-body';

    const titleLink = document.createElement('a');
    titleLink.className = 'bili-im-plus-video-title';
    titleLink.href = href;
    titleLink.target = '_blank';
    titleLink.rel = 'noopener noreferrer';
    titleLink.textContent = titleText;

    const footer = document.createElement('div');
    footer.className = 'bili-im-plus-video-footer';

    const meta = document.createElement('span');
    meta.className = 'bili-im-plus-video-meta';
    if (item.status === 'resolving') meta.textContent = '解析视频信息…';
    else if (item.status === 'resolve-failed') meta.textContent = '解析失败';
    else if (item.status === 'sending') meta.textContent = '发送中…';
    else if (item.status === 'failed') meta.textContent = '发送失败';
    else meta.textContent = authorText ? `UP · ${authorText}` : (item.videoInfo?.bvid || item.videoId);

    footer.append(meta);
    body.append(titleLink, footer);
    card.append(cover, body);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'bili-im-plus-image-remove';
    removeBtn.dataset.biliImPlusImageRemove = String(item.id);
    removeBtn.title = '移除视频卡片';
    removeBtn.setAttribute('aria-label', '移除视频卡片');
    removeBtn.disabled = draft.sending;
    removeBtn.innerHTML = '<svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
    removeBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      removeItemById(item.id);
    });

    wrapper.append(card, removeBtn);
    return wrapper;
  }

  function renderTray() {
    if (lightbox) updateLightboxView();
    if (!draft || !draft.items.length) {
      clearHostMarkers();
      return;
    }
    // 发送过程中如果用户已切换到其他会话，不在新会话输入框里显示旧会话的附件，但继续完成已确认的投递。
    const current = resolveRecipient();
    if (draft.sending && (!current.ok || current.uid !== draft.recipient.uid)) {
      clearHostMarkers();
      return;
    }

    const editor = findEditor();
    if (!editor) {
      clearHostMarkers();
      return;
    }
    const mount = trayMountFor(editor);
    if (!mount) return;

    clearHostMarkers();
    if (mount.box) {
      mount.box.dataset.biliImPlusHasImages = 'true';
      if (mount.isSendBox) mount.box.dataset.biliImPlusImageBox = 'true';
      if (draft.sending) mount.box.dataset.biliImPlusImagesSending = 'true';
    }
    if (mount.footer) {
      mount.footer.dataset.biliImPlusImageFooter = 'true';
    }

    const tray = document.createElement('div');
    tray.className = 'bili-im-plus-image-tray';
    tray.dataset.biliImPlusImageTray = 'true';
    tray.dataset.recipientUid = draft.recipient.uid;
    tray.setAttribute('role', 'region');
    tray.setAttribute('aria-label', `待发送附件（发送给 ${draft.recipient.name}）`);

    const list = document.createElement('div');
    list.className = 'bili-im-plus-image-list';

    for (const item of draft.items) {
      list.append(item.kind === 'video' ? renderVideoItem(item) : renderImageItem(item));
    }

    tray.append(list);
    if (draft.error) {
      const errorBox = document.createElement('div');
      errorBox.className = 'bili-im-plus-image-error';
      errorBox.setAttribute('role', 'alert');
      errorBox.textContent = draft.error;
      tray.append(errorBox);
    }

    mount.container.insertBefore(tray, mount.before);
  }

  function ensureDraftFor(auth, recipient) {
    // 如果当前草稿属于另一个会话或账号，先清空再挂载新会话草稿。
    if (draft && (draft.recipient.uid !== recipient.uid || draft.senderUid !== auth.uid)) {
      clearDraft();
    }
    return draft || {
      recipient,
      senderUid: auth.uid,
      items: [],
      sending: false,
      error: '',
    };
  }

  function getCachedVideo(videoId) {
    const cached = videoCache.get(videoId);
    if (!cached) return null;
    if (Date.now() >= cached.expire) {
      videoCache.delete(videoId);
      return null;
    }
    return cached.info;
  }

  function cacheVideoInfo(videoId, info) {
    const entry = { info, expire: Date.now() + VIDEO_CACHE_TTL_MS };
    videoCache.set(videoId, entry);
    if (info.bvid) videoCache.set(info.bvid, entry);
    if (info.aid) videoCache.set(`av${info.aid}`, entry);
  }

  function hasQueuedVideo(activeDraft, videoId, info = null) {
    return activeDraft.items.some((item) => {
      if (item.kind !== 'video') return false;
      if (item.videoId === videoId) return true;
      if (info?.aid && item.videoInfo?.aid === info.aid) return true;
      if (info?.bvid && (item.videoId === info.bvid || item.videoInfo?.bvid === info.bvid)) return true;
      return false;
    });
  }

  async function resolveVideoItem(targetDraft, item) {
    const controller = new AbortController();
    item.controller = controller;
    try {
      const info = await fetchVideoCardInfo(item.videoId, {
        fallbackTitle: item.fallbackTitle,
        signal: controller.signal,
      });
      if (controller.signal.aborted || draft !== targetDraft || !targetDraft.items.includes(item)) return;
      item.controller = null;
      cacheVideoInfo(item.videoId, info);
      const duplicate = targetDraft.items.some((other) => (
        other !== item && other.kind === 'video' && other.videoInfo?.aid === info.aid
      ));
      if (duplicate) {
        const pos = targetDraft.items.indexOf(item);
        if (pos >= 0) targetDraft.items.splice(pos, 1);
        refreshDraftError(targetDraft);
        renderTray();
        showNotice('该视频已在待发送列表中');
        return;
      }
      item.videoInfo = info;
      item.status = 'ready';
      item.error = '';
      refreshDraftError(targetDraft);
      renderTray();
    } catch (error) {
      if (controller.signal.aborted || draft !== targetDraft || !targetDraft.items.includes(item)) return;
      item.controller = null;
      logger.warn('视频信息解析失败', error);
      item.status = 'resolve-failed';
      item.error = error.message || '无法获取视频信息';
      targetDraft.error = `视频信息解析失败（${item.error}），请移除后重试`;
      renderTray();
    }
  }

  function addVideoCards(entries, auth, recipient) {
    if (!entries.length) return false;
    if (draft?.sending) {
      showNotice('当前附件正在发送，请稍候');
      return false;
    }

    const activeDraft = ensureDraftFor(auth, recipient);
    let added = 0;
    let skippedDuplicate = 0;
    let hitLimit = false;
    const toResolve = [];

    for (const entry of entries) {
      const cached = getCachedVideo(entry.videoId);
      if (hasQueuedVideo(activeDraft, entry.videoId, cached)) {
        skippedDuplicate += 1;
        continue;
      }
      if (activeDraft.items.length >= MAX_QUEUED_IMAGES) {
        hitLimit = true;
        break;
      }
      const item = {
        id: nextId++,
        kind: 'video',
        videoId: entry.videoId,
        canonicalUrl: entry.canonicalUrl,
        rawText: entry.rawText,
        fallbackTitle: entry.fallbackTitle,
        hasTimestampOrPart: entry.hasTimestampOrPart,
        videoInfo: cached,
        status: cached ? 'ready' : 'resolving',
        error: '',
        controller: null,
      };
      activeDraft.items.push(item);
      if (!cached) toResolve.push(item);
      added += 1;
    }

    if (added > 0) {
      activeDraft.recipient = recipient;
      refreshDraftError(activeDraft);
      draft = activeDraft;
      renderTray();
      for (const item of toResolve) {
        void resolveVideoItem(activeDraft, item);
      }
    }

    if (hitLimit) {
      showNotice(`单次最多附带 ${MAX_QUEUED_IMAGES} 个附件`);
    } else if (skippedDuplicate > 0 && added === 0) {
      showNotice('该视频已在待发送列表中');
    }
    return added > 0;
  }

  function addImages(entries) {
    if (!entries.length) return false;
    if (draft?.sending) {
      showNotice('当前附件正在发送，请稍候');
      return false;
    }

    const auth = getAuth();
    if (!auth) {
      showNotice('请先登录 B 站后再发送图片');
      return false;
    }

    const recipient = resolveRecipient();
    if (!recipient.ok) {
      showNotice(
        recipient.reason === 'not-whisper'
          ? '仅支持在普通一对一私信会话中添加图片'
          : '无法确认当前私信收件人，请重新选中会话后再试',
      );
      return false;
    }

    const activeDraft = ensureDraftFor(auth, recipient);

    let added = 0;
    let firstError = '';
    let hitLimit = false;
    for (const { file, mime } of entries) {
      if (activeDraft.items.length >= MAX_QUEUED_IMAGES) {
        hitLimit = true;
        break;
      }
      const validation = validatePastedImage(file, mime);
      if (!validation.ok) {
        if (!firstError) firstError = validation.error;
        continue;
      }
      activeDraft.items.push({
        id: nextId++,
        kind: 'image',
        file,
        imageType: validation.imageType,
        objectUrl: URL.createObjectURL(file),
        status: 'ready',
        uploaded: null,
        error: '',
      });
      added += 1;
    }

    if (added > 0) {
      activeDraft.recipient = recipient;
      refreshDraftError(activeDraft);
      draft = activeDraft;
      renderTray();
    }

    if (hitLimit) {
      showNotice(
        activeDraft.items.some((item) => item.kind === 'video')
          ? `单次最多附带 ${MAX_QUEUED_IMAGES} 个附件`
          : `单次最多附带 ${MAX_QUEUED_IMAGES} 张图片`,
      );
    } else if (firstError) {
      showNotice(added > 0 ? `部分图片未添加：${firstError}` : firstError);
    }
    return added > 0;
  }

  function handlePaste(event) {
    const editor = findEditor();
    if (!editor || !(event.target instanceof Node) ||
        (event.target !== editor && !editor.contains(event.target))) {
      return;
    }
    if (features.image) {
      const images = extractPastedImages(event.clipboardData);
      if (images.length) {
        event.preventDefault();
        event.stopImmediatePropagation();
        addImages(images);
        return;
      }
    }

    if (!features.videoCard) return;

    const rawText = event.clipboardData?.getData('text/plain') || event.clipboardData?.getData('Text') || '';
    if (!rawText) return;
    const videos = parsePastedVideoLinks(rawText);
    if (!videos.length) return;

    const auth = getAuth();
    if (!auth) return;
    if (!bindingState.loaded || bindingState.uid !== auth.uid) {
      void refreshBindingState();
      return;
    }
    if (!bindingState.bound) {
      showNotice('私信视频卡片需先点击工具栏 Bili Plus 图标扫码绑定，本次已按纯文本粘贴', 3600);
      return;
    }

    const recipient = resolveRecipient();
    if (!recipient.ok) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    addVideoCards(videos, auth, recipient);
  }

  function findNativeImageButton(target) {
    if (!(target instanceof Element)) return null;
    const button = target.closest('[class*="_MessageSendBox__ToolBtn_"], [data-bili-im-image-picker="true"]');
    if (!button || !isVisible(button)) return null;
    if (button.matches('[data-bili-im-image-picker="true"]')) return button;
    return button.querySelector('.sic-BDC-image_line, [class*="image_line"]') ? button : null;
  }

  function removeFileInput(input = activeFileInput) {
    if (!input) return;
    if (activeFileInput === input) activeFileInput = null;
    input.remove();
  }

  function openImagePicker() {
    removeFileInput();
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = Object.keys(ALLOWED_IMAGE_TYPES).join(',');
    input.multiple = true;
    input.hidden = true;
    input.style.display = 'none';
    input.dataset.biliImPlusFileInput = 'true';
    activeFileInput = input;

    const finish = () => removeFileInput(input);
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []);
      finish();
      if (!files.length) return;
      const added = addImages(files.map((file) => ({ file, mime: file.type })));
      if (added) findEditor()?.focus();
    }, { once: true });
    input.addEventListener('cancel', finish, { once: true });

    (document.body || document.documentElement).append(input);
    input.click();
  }

  function handleToolbarImageClick(event) {
    if (!features.image) return;
    if (event.button !== 0) return;
    if (!findNativeImageButton(event.target)) return;
    // 仅在普通一对一私信中接管选图按钮；客服/群聊继续保留原站行为（例如客服视频上传）。
    const recipient = resolveRecipient();
    if (!recipient.ok) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    if (draft?.sending) {
      showNotice('当前附件正在发送，请稍候');
      return;
    }
    if (!getAuth()) {
      showNotice('请先登录 B 站后再发送图片');
      return;
    }
    openImagePicker();
  }

  function hasImages() {
    return Boolean(draft?.items.length);
  }

  function isSending() {
    return Boolean(draft?.sending);
  }

  function formatCountSummary(imageCount, videoCount) {
    const parts = [];
    if (imageCount > 0) parts.push(`${imageCount} 张图片`);
    if (videoCount > 0) parts.push(`${videoCount} 张视频卡片`);
    return parts.join('、');
  }

  /**
   * 在触发发送（点击发送按钮或回车）时同步核对收件人与登录态，并锁定投递上下文。
   */
  function prepareSend() {
    if (!draft || !draft.items.length || draft.sending) return null;
    if (draft.items.some((item) => item.status === 'resolving')) {
      showNotice('视频信息解析中，请稍候');
      return null;
    }
    if (draft.items.some((item) => item.status === 'resolve-failed')) {
      showNotice('存在解析失败的视频，请先移除后再发送', 3200);
      return null;
    }
    const auth = getAuth();
    if (!auth || auth.uid !== draft.senderUid) {
      clearDraft();
      showNotice('登录状态已变更，请重新登录或刷新后再试');
      return null;
    }
    const current = resolveRecipient();
    if (!current.ok || current.uid !== draft.recipient.uid) {
      clearDraft();
      showNotice('当前会话已切换，已取消发送');
      return null;
    }

    const hasVideos = draft.items.some((item) => item.kind === 'video');
    let buvid = '';
    let ticket = '';
    if (hasVideos) {
      if (bindingState.loaded && bindingState.uid === auth.uid && !bindingState.bound) {
        showNotice('视频卡片绑定已失效，请点击工具栏 Bili Plus 图标重新扫码绑定', 3600);
        return null;
      }
      buvid = readCookie('buvid3');
      ticket = readCookie('bili_ticket');
      if (!buvid || !ticket) {
        showNotice('网页会话信息不完整，请刷新页面后重试', 3600);
        return null;
      }
    }

    const confirmedDraft = draft;
    closeLightbox();
    confirmedDraft.sending = true;
    confirmedDraft.error = '';
    const queue = [...confirmedDraft.items];
    renderTray();
    return {
      draft: confirmedDraft,
      auth,
      recipientUid: confirmedDraft.recipient.uid,
      recipientName: confirmedDraft.recipient.name,
      buvid,
      ticket,
      queue,
    };
  }

  async function flushSend(job) {
    if (!job || draft !== job.draft) return;
    const { auth, recipientUid, recipientName, buvid, ticket, queue } = job;
    let sentImages = 0;
    let sentVideos = 0;
    let uncertainImages = 0;
    let uncertainVideos = 0;
    let videoAuthFailed = false;
    const failedMessages = [];

    for (let index = 0; index < queue.length; index += 1) {
      const item = queue[index];
      if (draft !== job.draft) return;
      if (index > 0) await sleep(SEND_INTERVAL_MS);

      if (item.kind === 'video') {
        if (videoAuthFailed) {
          item.status = 'failed';
          item.error = '视频卡片绑定已失效，请点击工具栏 Bili Plus 图标重新扫码绑定';
          failedMessages.push(item.error);
          renderTray();
          continue;
        }
        item.status = 'sending';
        item.error = '';
        renderTray();
        const result = await sendVideoCardMessage(auth, recipientUid, item.videoInfo, buvid, ticket);

        if (result.success) {
          sentVideos += 1;
          const pos = job.draft.items.indexOf(item);
          if (pos >= 0) job.draft.items.splice(pos, 1);
          disposeItem(item);
          renderTray();
          continue;
        }
        if (result.uncertain) {
          logger.warn('视频卡片投递结果未知', result.error);
          uncertainVideos += 1;
          const pos = job.draft.items.indexOf(item);
          if (pos >= 0) job.draft.items.splice(pos, 1);
          disposeItem(item);
          renderTray();
          continue;
        }
        if (result.authError) {
          logger.warn('视频卡片绑定已失效', result.error);
          videoAuthFailed = true;
          if (bindingState.uid === auth.uid) bindingState.bound = false;
          item.status = 'failed';
          item.error = '视频卡片绑定已失效，请点击工具栏 Bili Plus 图标重新扫码绑定';
          failedMessages.push(item.error);
          renderTray();
          continue;
        }
        logger.warn('视频卡片发送失败', result.error);
        item.status = 'failed';
        item.error = result.error || '视频卡片发送失败，请重试';
        failedMessages.push(item.error);
        renderTray();
        continue;
      }

      if (!item.uploaded) {
        item.status = 'uploading';
        item.error = '';
        renderTray();
        try {
          item.uploaded = await uploadImage(item.file, item.imageType, auth);
        } catch (error) {
          logger.warn('图片上传失败', error);
          item.status = 'failed';
          item.error = error.message || '图片上传失败，请重试';
          failedMessages.push(item.error);
          renderTray();
          continue;
        }
      }

      item.status = 'sending';
      renderTray();
      const result = await sendImageMessage(auth, recipientUid, item.uploaded);

      if (result.success) {
        sentImages += 1;
        const pos = job.draft.items.indexOf(item);
        if (pos >= 0) job.draft.items.splice(pos, 1);
        disposeItem(item);
        renderTray();
        continue;
      }

      if (result.uncertain) {
        logger.warn('图片投递结果未知', result.error);
        uncertainImages += 1;
        const pos = job.draft.items.indexOf(item);
        if (pos >= 0) job.draft.items.splice(pos, 1);
        disposeItem(item);
        renderTray();
        continue;
      }

      logger.warn('图片发送失败', result.error);
      item.status = 'failed';
      item.error = result.error || '发送失败，请重试';
      failedMessages.push(item.error);
      renderTray();
    }

    if (draft !== job.draft) return;
    job.draft.sending = false;

    const current = resolveRecipient();
    const stillSameSession = current.ok && current.uid === recipientUid;
    const remainingImages = job.draft.items.filter((item) => item.kind === 'image').length;
    const remainingVideos = job.draft.items.filter((item) => item.kind === 'video').length;
    const remainingFailed = job.draft.items.length;
    const sentTotal = sentImages + sentVideos;
    const uncertainTotal = uncertainImages + uncertainVideos;

    if (remainingFailed === 0) {
      clearDraft(stillSameSession);
      if (uncertainTotal > 0) {
        const prefix = sentTotal > 0 ? `已发送 ${formatCountSummary(sentImages, sentVideos)}，` : '';
        showNotice(`${prefix}${formatCountSummary(uncertainImages, uncertainVideos)}向 ${recipientName} 投递结果未知，请查看会话确认，避免重复发送`, 5000);
      } else if (sentTotal > 0) {
        if (stillSameSession) {
          if (sentImages === 1 && sentVideos === 0) showNotice('图片已发送');
          else if (sentVideos === 1 && sentImages === 0) showNotice('视频卡片已发送');
          else showNotice(`已发送 ${formatCountSummary(sentImages, sentVideos)}`);
        } else {
          showNotice(`已向 ${recipientName} 发送 ${formatCountSummary(sentImages, sentVideos)}`);
        }
      }
      return;
    }

    // 有明确失败的附件：如果还在原会话则保留失败项供重试；若已切走则清理草稿并提示。
    const firstFailure = failedMessages[0] || '请重试';
    if (stillSameSession) {
      job.draft.error = videoAuthFailed && remainingImages === 0
        ? '视频卡片绑定已失效，请点击工具栏 Bili Plus 图标重新扫码绑定'
        : `${formatCountSummary(remainingImages, remainingVideos)}发送失败（${firstFailure}），点击「发送」或按回车可重试`;
      renderTray();
      if (uncertainTotal > 0) {
        showNotice(`${formatCountSummary(uncertainImages, uncertainVideos)}结果未知，请查看会话确认，避免重复发送`, 5000);
      }
    } else {
      clearDraft();
      const parts = [];
      if (sentTotal > 0) parts.push(`成功 ${formatCountSummary(sentImages, sentVideos)}`);
      parts.push(`失败 ${formatCountSummary(remainingImages, remainingVideos)}（${firstFailure}）`);
      if (uncertainTotal > 0) parts.push(`${formatCountSummary(uncertainImages, uncertainVideos)}结果未知请查看会话`);
      showNotice(`向 ${recipientName} 发送附件：${parts.join('，')}`, 5000);
    }
  }

  function sync() {
    if (!draft) return;
    const current = resolveRecipient();
    if (!draft.sending) {
      if (!current.ok || current.uid !== draft.recipient.uid) {
        clearDraft();
        return;
      }
      // 同一会话下如果 DOM 被框架重建导致托盘丢失，重新挂载回来。
      if (!document.querySelector(IMAGE_TRAY_SELECTOR)) {
        renderTray();
      }
      return;
    }
    // 发送中如果切走了会话，确保新会话输入框不显示旧会话的托盘。
    if (!current.ok || current.uid !== draft.recipient.uid) {
      if (document.querySelector(IMAGE_TRAY_SELECTOR)) clearHostMarkers();
    } else if (!document.querySelector(IMAGE_TRAY_SELECTOR) && draft.items.length) {
      renderTray();
    }
  }

  function handleKeyDown(event) {
    if (!lightbox) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeLightbox();
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      stepLightbox(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      stepLightbox(1);
    }
  }

  function install() {
    document.addEventListener('paste', handlePaste, true);
    document.addEventListener('click', handleToolbarImageClick, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    window.addEventListener('focus', () => { void refreshFeatureState(); });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void refreshFeatureState();
    });
    if (features.videoCard) void refreshBindingState();
  }

  return {
    install,
    sync,
    hasImages,
    isSending,
    prepareSend,
    flushSend,
    refreshBindingState,
    setBindingState,
    setFeatures,
  };
}
