import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  extractPastedImages,
  formatByteSize,
  MAX_GIF_BYTES,
  MAX_IMAGE_BYTES,
  MAX_QUEUED_IMAGES,
  parseContactRowUid,
  parseWhisperHashUid,
  validatePastedImage,
} from '../src/im/image-paste.js';
import { encWbi, extractWbiKey, parseWbiImgUrls } from '../src/shared/wbi.js';

test('仅匹配普通一对一私信路由和单聊联系人行 UID', () => {
  assert.equal(parseWhisperHashUid('#/whisper/mid12345'), '12345');
  assert.equal(parseWhisperHashUid('#/whisper/mid12345?spm_id_from=333'), '12345');
  assert.equal(parseWhisperHashUid('#/whisper/mid12345/'), '12345');
  assert.equal(parseWhisperHashUid('#/whisper'), '');
  assert.equal(parseWhisperHashUid('#/whisper/mygroups/fans12345'), '');
  assert.equal(parseWhisperHashUid('#/whisper/customer/shop0'), '');
  assert.equal(parseWhisperHashUid('#/whisper/mid0'), '');
  assert.equal(parseWhisperHashUid('#/reply'), '');

  assert.equal(parseContactRowUid('contact_12345'), '12345');
  assert.equal(parseContactRowUid('contact_0_0'), '');
  assert.equal(parseContactRowUid('contact_12_34'), '');
  assert.equal(parseContactRowUid('group_12345'), '');
});

test('图片格式与大小校验遵循单聊规则（PNG/JPEG ≤ 20 MiB，GIF ≤ 1 MiB）', () => {
  assert.deepEqual(validatePastedImage({ type: 'image/png', size: 1024 }), { ok: true, imageType: 'png' });
  assert.deepEqual(validatePastedImage({ type: 'image/jpeg', size: MAX_IMAGE_BYTES }), { ok: true, imageType: 'jpeg' });
  assert.deepEqual(validatePastedImage({ type: 'image/gif', size: MAX_GIF_BYTES }), { ok: true, imageType: 'gif' });
  assert.deepEqual(validatePastedImage({ type: '', size: 512 }, 'image/png'), { ok: true, imageType: 'png' });

  const overGif = validatePastedImage({ type: 'image/gif', size: MAX_GIF_BYTES + 1 });
  assert.equal(overGif.ok, false);
  assert.match(overGif.error, /1 MiB/);

  const overPng = validatePastedImage({ type: 'image/png', size: MAX_IMAGE_BYTES + 1 });
  assert.equal(overPng.ok, false);
  assert.match(overPng.error, /20 MiB/);

  const unsupported = validatePastedImage({ type: 'image/webp', size: 1024 });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error, /PNG|JPEG|GIF/);

  const empty = validatePastedImage({ type: 'image/png', size: 0 });
  assert.equal(empty.ok, false);
});

test('剪贴板提取区分图片文件与纯文本，并格式化大小', () => {
  const pngFile = { type: 'image/png', size: 2048 };
  const textOnly = {
    items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }],
    files: [],
  };
  assert.deepEqual(extractPastedImages(textOnly), []);

  const withHtmlAndImage = {
    items: [
      { kind: 'string', type: 'text/html', getAsFile: () => null },
      { kind: 'file', type: 'image/png', getAsFile: () => pngFile },
    ],
    files: [pngFile],
  };
  assert.deepEqual(extractPastedImages(withHtmlAndImage), [{ file: pngFile, mime: 'image/png' }]);

  const fallbackFiles = {
    items: [],
    files: [{ type: 'image/gif', size: 4096 }, { type: 'application/pdf', size: 1024 }],
  };
  assert.equal(extractPastedImages(fallbackFiles).length, 1);
  assert.equal(extractPastedImages(fallbackFiles)[0].mime, 'image/gif');

  assert.equal(formatByteSize(512), '512 B');
  assert.equal(formatByteSize(1536), '1.5 KB');
  assert.equal(formatByteSize(200 * 1024), '200 KB');
  assert.equal(formatByteSize(2.5 * 1024 * 1024), '2.50 MB');
  assert.equal(MAX_QUEUED_IMAGES, 9);
});

test('共享 WBI 模块解析页面缓存并生成稳定签名', () => {
  const imgUrl = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png';
  const subUrl = 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png';
  const key = extractWbiKey(imgUrl, subUrl);
  assert.equal(key.length, 32);
  assert.equal(parseWbiImgUrls(`${imgUrl}-${subUrl}`), key);
  assert.equal(parseWbiImgUrls(`//i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png-//i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png`), key);
  assert.equal(parseWbiImgUrls('invalid'), '');

  const signed = encWbi({ w_sender_uid: '9001', w_receiver_id: '1001', w_dev_id: 'DEV-1' }, key, 1700000000);
  assert.match(signed, /^w_dev_id=DEV-1&w_receiver_id=1001&w_sender_uid=9001&wts=1700000000&w_rid=[0-9a-f]{32}$/);
});
