import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { launchExtension } from './browser.js';

const imUrl = 'https://message.bilibili.com/#/whisper';
const quoteAction = '[data-bili-im-plus-quote-action="true"]';
const quoteBanner = '[data-bili-im-plus-quote-banner="true"]';
const imageTray = '[data-bili-im-plus-image-tray="true"]';
const imageLightbox = '[data-bili-im-plus-image-lightbox="true"]';
const tagCharacters = /[\u{E0020}-\u{E007F}]/gu;
const samplePngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wbiImgUrl = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png';
const wbiSubUrl = 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png';

async function dispatchImagePaste(editor, specs = [{}], text = '') {
  const list = Array.isArray(specs) ? specs : [specs];
  await editor.evaluate((element, payload) => {
    const dt = new DataTransfer();
    for (const item of payload.list) {
      const raw = atob(item.base64 || payload.defaultBase64);
      const bytes = new Uint8Array(item.sizeOverride || raw.length);
      for (let index = 0; index < raw.length && index < bytes.length; index += 1) {
        bytes[index] = raw.charCodeAt(index);
      }
      dt.items.add(new File([bytes], item.name || 'clip.png', { type: item.type || 'image/png' }));
    }
    if (payload.text) dt.setData('text/plain', payload.text);
    element.focus();
    element.dispatchEvent(new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    }));
  }, { list, text, defaultBase64: samplePngBase64 });
}

async function dispatchTextPaste(editor, text) {
  await editor.evaluate((element, value) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', value);
    element.focus();
    element.dispatchEvent(new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    }));
  }, text);
}

test('私信引用使用原发送流程、还原草稿并支持关闭', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context, extensionId } = extension;
  const fixture = await readFile(new URL('./im-fixture.html', import.meta.url), 'utf8');
  await context.route('https://message.bilibili.com/**', (route) => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: fixture,
  }));

  const page = await context.newPage();
  await page.goto(imUrl);
  await page.locator('#bili-im-plus-styles').waitFor({ state: 'attached' });
  const textMessage = page.locator('._Msg_fixture_1');
  const videoMessage = page.locator('._Msg_fixture_2');
  const editor = page.locator('.content-input');
  const banner = page.locator(quoteBanner);
  const action = page.locator(quoteAction);

  await textMessage.click({ button: 'right' });
  await action.waitFor();
  assert.deepEqual(await page.locator('#menu button').allTextContents(), ['撤回', '引用', '删除']);
  await action.click();
  assert.equal(await banner.locator('.bili-im-plus-quote-content').textContent(), '今天天气真好，适合出去散步和拍照');
  await editor.press('Backspace');
  await banner.waitFor({ state: 'detached' });

  await textMessage.click({ button: 'right' });
  await action.click();
  await editor.fill('确实适合散步');
  await page.getByRole('button', { name: '发送' }).click();
  const rendered = page.locator('[data-msg-key="200000000000000001"]');
  const quote = rendered.locator('.bili-im-plus-message-quote');
  await quote.waitFor();
  const sent = await page.locator('body').getAttribute('data-last-sent');
  assert.equal(sent.replace(tagCharacters, ''), '回复：今天天气真好，适合出去散步和拍照\n------------\n确实适合散步');
  assert.equal(await rendered.getAttribute('data-bili-im-plus-reference-key'), '100000000000000001');
  assert.equal(await rendered.locator('.bili-im-plus-message-reply').textContent(), '确实适合散步');
  await quote.click();
  assert.match(await textMessage.getAttribute('class'), /bili-im-plus-target-highlight/);
  await banner.waitFor({ state: 'detached' });

  await page.locator('._Msg_fixture_3').click({ button: 'right' });
  assert.deepEqual(await page.locator('#menu button').allTextContents(), ['举报', '删除']);

  await videoMessage.click({ button: 'right' });
  await action.click();
  const videoTitle = await videoMessage.locator('.title').textContent();
  assert.equal(await banner.locator('.bili-im-plus-quote-content').textContent(), Array.from(videoTitle).slice(0, 20).join(''));
  assert.match(await banner.textContent(), /引用视频/);
  await page.locator('body').evaluate((body) => { body.dataset.rejectSend = 'true'; });
  await editor.fill('稍后再看');
  await editor.press('Enter');
  assert.match(await page.locator('body').getAttribute('data-last-attempt'), /稍后再看/);
  await page.waitForFunction(() => document.querySelector('.content-input').innerText === '稍后再看');
  assert.equal(await banner.isVisible(), true);
  await page.locator('body').evaluate((body) => { delete body.dataset.rejectSend; });
  await editor.press('Enter');
  const videoReply = page.locator('[data-msg-key="200000000000000002"]');
  await videoReply.locator('.bili-im-plus-message-reply').waitFor();
  assert.equal(await videoReply.getAttribute('data-bili-im-plus-reference-key'), '100000000000000002');
  await banner.waitFor({ state: 'detached' });

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.locator('#tab-im').click();
  await popup.waitForFunction(() => document.getElementById('im-quote-enabled').checked);
  await popup.locator('#im-quote-enabled').uncheck();
  await popup.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings?.imQuoteEnabled === false);
  await page.reload();
  await textMessage.click({ button: 'right' });
  assert.deepEqual(await page.locator('#menu button').allTextContents(), ['撤回', '删除']);
  await popup.locator('#im-image-enabled').uncheck();
  await popup.locator('#im-video-card-enabled').uncheck();
  await popup.waitForFunction(async () => {
    const s = (await chrome.storage.local.get('settings')).settings;
    return s?.imImageEnabled === false && s?.imVideoCardEnabled === false;
  });
  await page.reload();
  assert.equal(await page.locator('#bili-im-plus-styles').count(), 0);
});

test('私信多图粘贴托盘支持与文字混排拆分发送、单图移除、部分失败重试、切会话锁定收件人与不确定结果提示', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context } = extension;
  const fixture = await readFile(new URL('./im-fixture.html', import.meta.url), 'utf8');
  const cors = {
    'access-control-allow-origin': 'https://message.bilibili.com',
    'access-control-allow-credentials': 'true',
  };

  await context.addCookies([
    { name: 'DedeUserID', value: '9001', url: 'https://message.bilibili.com/' },
    { name: 'bili_jct', value: 'im-csrf', url: 'https://message.bilibili.com/' },
  ]);
  await context.route('https://message.bilibili.com/**', (route) => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: fixture,
  }));

  const uploads = [];
  const sends = [];
  let failUploadIndex = -1;
  let holdNextUpload = false;
  let sendMode = 'ok';
  let releasePendingUpload = null;
  let uploadStarted = null;

  await context.route('https://api.bilibili.com/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/x/web-interface/nav') {
      return route.fulfill({
        headers: cors,
        json: { code: 0, data: { wbi_img: { img_url: wbiImgUrl, sub_url: wbiSubUrl } } },
      });
    }
    if (url.pathname === '/x/dynamic/feed/draw/upload_bfs') {
      const idx = uploads.length;
      uploads.push(route.request().postData() || '');
      if (idx === failUploadIndex) {
        return route.fulfill({ headers: cors, json: { code: -400, message: '上传服务忙' } });
      }
      if (holdNextUpload) {
        holdNextUpload = false;
        uploadStarted?.();
        await new Promise((resolve) => { releasePendingUpload = resolve; });
      }
      return route.fulfill({
        headers: cors,
        json: {
          code: 0,
          data: {
            image_url: `https://i0.hdslb.com/bfs/im/uploaded-${idx + 1}.png`,
            image_width: 320,
            image_height: 180,
            img_size: 12,
          },
        },
      });
    }
    return route.fulfill({ headers: cors, json: { code: 0, data: {} } });
  });

  await context.route('https://api.vc.bilibili.com/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/web_im/v1/web_im/send_msg') {
      const form = Object.fromEntries(new URLSearchParams(route.request().postData() || ''));
      const query = Object.fromEntries(url.searchParams.entries());
      sends.push({ query, form });
      if (sendMode === 'uncertain') {
        return route.fulfill({ headers: cors, status: 503, json: { code: -500 } });
      }
      return route.fulfill({ headers: cors, json: { code: 0, data: { msg_key: `30000000000000000${sends.length}` } } });
    }
    return route.fulfill({ headers: cors, json: { code: 0, data: {} } });
  });

  const page = await context.newPage();
  await page.goto('https://message.bilibili.com/#/whisper/mid1001');
  await page.locator('#bili-im-plus-styles').waitFor({ state: 'attached' });

  const editor = page.locator('.content-input');
  const tray = page.locator(imageTray);
  const banner = page.locator(quoteBanner);
  const notice = page.locator('[data-bili-im-plus-notice="true"]');
  const sendButton = page.locator('#send');

  // 1. 纯文本粘贴走原流程
  await dispatchTextPaste(editor, '原始文字草稿');
  assert.equal(await editor.innerText(), '原始文字草稿');
  assert.equal(await tray.count(), 0);

  // 2. 连贴多张图片 + 单张移除 + 清空，均保留文字草稿与引用状态
  await page.locator('._Msg_fixture_1').click({ button: 'right' });
  await page.locator(quoteAction).click();
  await banner.waitFor();

  await dispatchImagePaste(editor, [{ name: 'a.png' }, { name: 'b.png' }], 'https://example.com/no-paste.png');
  await dispatchImagePaste(editor, [{ name: 'c.png' }]);
  await tray.waitFor();
  assert.equal(await tray.locator('.bili-im-plus-image-item').count(), 3);
  assert.equal(await tray.getAttribute('data-recipient-uid'), '1001');
  assert.equal(await editor.innerText(), '原始文字草稿');
  assert.equal(await banner.isVisible(), true);

  // 点击缩略图查看原图，支持左右切换与 Esc 关闭
  const lightbox = page.locator(imageLightbox);
  await tray.locator('.bili-im-plus-image-frame').first().click();
  await lightbox.waitFor();
  assert.match(await lightbox.locator('.bili-im-plus-lightbox-meta').textContent(), /1 \/ 3/);
  await lightbox.locator('[data-bili-im-plus-lightbox-next="true"]').click();
  assert.match(await lightbox.locator('.bili-im-plus-lightbox-meta').textContent(), /2 \/ 3/);
  await page.keyboard.press('Escape');
  await lightbox.waitFor({ state: 'detached' });

  await tray.locator('.bili-im-plus-image-remove').nth(1).click();
  assert.equal(await tray.locator('.bili-im-plus-image-item').count(), 2);

  await tray.locator('.bili-im-plus-image-remove').first().click();
  await tray.locator('.bili-im-plus-image-remove').first().click();
  await tray.waitFor({ state: 'detached' });
  assert.equal(await editor.innerText(), '原始文字草稿');
  assert.equal(await banner.isVisible(), true);

  // 2.5 点击原生选图按钮：接管到多图托盘（支持多选且不直接发送）
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('#native-pic-btn').click(),
  ]);
  assert.equal(chooser.isMultiple(), true);
  assert.equal(await page.locator('body').getAttribute('data-native-image-picker-clicked'), null);
  const pngBuffer = Buffer.from(samplePngBase64, 'base64');
  await chooser.setFiles([
    { name: 'pick1.png', mimeType: 'image/png', buffer: pngBuffer },
    { name: 'pick2.png', mimeType: 'image/png', buffer: pngBuffer },
  ]);
  await tray.waitFor();
  assert.equal(await tray.locator('.bili-im-plus-image-item').count(), 2);
  assert.equal(uploads.length, 0);
  assert.equal(sends.length, 0);

  // 3. 确认发送前切会话：自动清空未发送图片托盘
  await page.locator('[data-id="contact_1002"]').click();
  await tray.waitFor({ state: 'detached' });

  // 4. 格式与大小限制校验
  await dispatchImagePaste(editor, [{ name: 'bad.webp', type: 'image/webp' }]);
  assert.equal(await tray.count(), 0);
  assert.match(await notice.textContent(), /PNG|JPEG|GIF/);

  await dispatchImagePaste(editor, [{ name: 'big.gif', type: 'image/gif', sizeOverride: 1024 * 1024 + 10 }]);
  assert.equal(await tray.count(), 0);
  assert.match(await notice.textContent(), /1 MiB/);

  // 5. 切回会话 A：文字 + 引用 + 2 张图片同时提交，且第 2 张上传失败 ->
  //    文字走原生发送，第 1 张图片发成功并移除，仅第 2 张留在托盘等待重试
  await page.locator('[data-id="contact_1001"]').click();
  await page.locator('._Msg_fixture_1').click({ button: 'right' });
  await page.locator(quoteAction).click();
  await banner.waitFor();
  await editor.fill('图文一起发');
  await dispatchImagePaste(editor, [{ name: 'img1.png' }, { name: 'img2.png' }]);
  await tray.waitFor();

  failUploadIndex = 1;
  await sendButton.click();

  await tray.locator('.bili-im-plus-image-error').waitFor();
  assert.equal((await page.locator('body').getAttribute('data-last-sent')).replace(tagCharacters, ''), '回复：今天天气真好，适合出去散步和拍照\n------------\n图文一起发');
  assert.equal(await editor.innerText(), '');
  assert.equal(await tray.locator('.bili-im-plus-image-item').count(), 1);
  assert.equal(await tray.locator('.bili-im-plus-image-item').getAttribute('data-status'), 'failed');
  assert.match(await tray.locator('.bili-im-plus-image-error').textContent(), /上传服务忙/);
  assert.equal(uploads.length, 2);
  assert.match(uploads[0], /name="biz"[\r\n]+im/);
  assert.match(uploads[0], /name="csrf"[\r\n]+im-csrf/);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].form['msg[receiver_id]'], '1001');

  // 6. 仅图片重试（此时输入框为空），且上传过程中从会话 A 切到 B -> 投递收件人仍是 A（1001）
  failUploadIndex = -1;
  holdNextUpload = true;
  const started = new Promise((resolve) => { uploadStarted = resolve; });
  await editor.press('Enter');
  await started;
  await page.locator('[data-id="contact_1002"]').click();
  assert.equal(await page.evaluate(() => location.hash), '#/whisper/mid1002');
  assert.equal(await tray.count(), 0);
  releasePendingUpload();
  await page.waitForFunction(() => document.querySelector('[data-bili-im-plus-notice="true"]')?.textContent.includes('测试好友 A'));

  assert.equal(sends.length, 2);
  assert.equal(sends[1].query.w_sender_uid, '9001');
  assert.equal(sends[1].query.w_receiver_id, '1001');
  assert.match(sends[1].query.w_rid, /^[0-9a-f]{32}$/);
  assert.match(sends[1].query.wts, /^\d+$/);
  assert.equal(sends[1].form['msg[sender_uid]'], '9001');
  assert.equal(sends[1].form['msg[receiver_id]'], '1001');
  assert.equal(sends[1].form['msg[receiver_type]'], '1');
  assert.equal(sends[1].form['msg[msg_type]'], '2');
  assert.equal(sends[1].form.csrf, 'im-csrf');
  assert.equal(sends[1].form.csrf_token, 'im-csrf');
  assert.deepEqual(JSON.parse(sends[1].form['msg[content]']), {
    url: 'https://i0.hdslb.com/bfs/im/uploaded-3.png',
    width: 320,
    height: 180,
    imageType: 'png',
    size: 12,
    original: 1,
  });

  // 7. 投递结果未知（HTTP 503）：清除托盘、提示查看会话，且不自动重发
  sendMode = 'uncertain';
  await dispatchImagePaste(editor, [{ name: 'b-img.png' }]);
  await tray.waitFor();
  await sendButton.click();
  await tray.waitFor({ state: 'detached' });
  assert.match(await notice.textContent(), /结果未知|查看会话/);
  assert.equal(sends.length, 3);
  assert.equal(sends[2].form['msg[receiver_id]'], '1002');
});

test('私信视频卡片由独立开关控制，识别视频文案并与文字拆分发送', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context, worker, extensionId } = extension;
  const fixture = await readFile(new URL('./im-fixture.html', import.meta.url), 'utf8');
  const cors = {
    'access-control-allow-origin': 'https://message.bilibili.com',
    'access-control-allow-credentials': 'true',
  };

  await context.addCookies([
    { name: 'DedeUserID', value: '9001', url: 'https://message.bilibili.com/' },
    { name: 'bili_jct', value: 'im-csrf', url: 'https://message.bilibili.com/' },
    { name: 'buvid3', value: 'buvid-fixture', url: 'https://message.bilibili.com/' },
    { name: 'bili_ticket', value: 'ticket-fixture', url: 'https://message.bilibili.com/' },
  ]);
  await context.route('https://message.bilibili.com/**', (route) => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: fixture,
  }));

  await context.route('https://api.bilibili.com/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/x/web-interface/view') {
      const bvid = url.searchParams.get('bvid');
      if (bvid === 'BV128Ciz6EZZ') {
        return route.fulfill({
          headers: cors,
          json: {
            code: 0,
            data: {
              aid: 117755420410719,
              bvid: 'BV128Ciz6EZZ',
              title: '【明日方舟】摆完挂机全关卡攻略',
              pic: 'http://i1.hdslb.com/bfs/archive/fixture.jpg',
              owner: { name: '魔法Zc目录' },
              duration: 722,
            },
          },
        });
      }
      return route.fulfill({ headers: cors, json: { code: -404, message: '啥都木有' } });
    }
    return route.fulfill({ headers: cors, json: { code: 0, data: {} } });
  });

  await worker.evaluate(async () => {
    // 视频页 cardMode 为 false，仅绑定账号即可由私信独立开关 imVideoCardEnabled 控制。
    await chrome.storage.local.set({
      'share:9001': { recentSends: [], combo: null, cardMode: false },
      'card:9001': { accountId: '9001', accessKey: 'fixture-key', deviceId: 'dev-1' },
    });
    globalThis.imCardCalls = [];
    globalThis.fetch = async (url, options) => {
      if (url.startsWith('https://grpc.biliapi.net/')) {
        globalThis.imCardCalls.push({
          url,
          mid: options.headers['x-bili-mid'],
          buvid: options.headers.buvid,
          ticket: options.headers['x-bili-ticket'],
          bodyText: new TextDecoder().decode(options.body),
        });
        return new Response(null, { headers: { 'bili-status-code': '0' } });
      }
      return Response.json({ code: 0 });
    };
  });

  const page = await context.newPage();
  await page.goto('https://message.bilibili.com/#/whisper/mid1001');
  await page.locator('#bili-im-plus-styles').waitFor({ state: 'attached' });
  await page.waitForTimeout(80);

  const editor = page.locator('.content-input');
  const tray = page.locator(imageTray);
  const videoItem = tray.locator('.bili-im-plus-video-item');
  const shareText = '【【明日方舟】摆完挂机全关卡攻略】 https://www.bilibili.com/video/BV128Ciz6EZZ/?share_source=copy_web';

  // 混排文本（方案 A）不拦截
  await dispatchTextPaste(editor, '强烈推荐 https://www.bilibili.com/video/BV128Ciz6EZZ');
  assert.equal(await editor.innerText(), '强烈推荐 https://www.bilibili.com/video/BV128Ciz6EZZ');
  assert.equal(await tray.count(), 0);

  // 输入文字草稿再粘贴分享文案 -> 识别为视频卡且保留草稿，卡片上无「纯文本」按钮
  await editor.fill('快看这个攻略');
  await dispatchTextPaste(editor, shareText);
  await videoItem.waitFor();
  await page.waitForFunction(() => document.querySelector('.bili-im-plus-video-item')?.dataset.status === 'ready');
  assert.equal(await editor.innerText(), '快看这个攻略');
  assert.equal(await videoItem.locator('.bili-im-plus-video-plain').count(), 0);
  assert.match(await videoItem.locator('.bili-im-plus-video-meta').textContent(), /魔法Zc目录/);

  await page.locator('#send').click();
  await tray.waitFor({ state: 'detached' });

  assert.equal(await page.locator('body').getAttribute('data-last-sent'), '快看这个攻略');
  const cardCalls = await worker.evaluate(() => globalThis.imCardCalls);
  assert.equal(cardCalls.length, 1);
  assert.equal(cardCalls[0].mid, '9001');
  assert.equal(cardCalls[0].buvid, 'buvid-fixture');
  assert.equal(cardCalls[0].ticket, 'ticket-fixture');
  assert.match(cardCalls[0].bodyText, /"id":117755420410719/);
  assert.match(cardCalls[0].bodyText, /"source":5/);

  // 关闭「粘贴视频卡片」开关后，再粘贴视频文案保持纯文本
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.locator('#tab-im').click();
  await popup.waitForFunction(() => document.getElementById('im-video-card-enabled').checked);
  await popup.locator('#im-video-card-enabled').uncheck();
  await popup.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings?.imVideoCardEnabled === false);
  await page.bringToFront();
  await page.reload();
  await page.locator('#bili-im-plus-styles').waitFor({ state: 'attached' });
  await dispatchTextPaste(editor, shareText);
  assert.equal(await editor.innerText(), shareText);
  assert.equal(await tray.count(), 0);
});
