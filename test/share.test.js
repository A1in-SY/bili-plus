import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { launchExtension } from './browser.js';

const videoUrl = 'https://www.bilibili.com/video/BV1Test12345';
const entry = '[data-bili-plus-whisper]';
const dialog = '#bili-plus-whisper-dialog';
const fixture = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>测试视频</title>
<h1 class="video-title">测试视频</h1><div class="video-share-dropdown"><div class="share-btns">
<button class="share-btn">原分享入口</button></div></div></html>`;

async function withShareRoot(cdp, selector, action) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: dialog });
  if (!nodeId) return null;
  const { node } = await cdp.send('DOM.describeNode', { nodeId, depth: 1, pierce: true });
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: node.shadowRoots[0].backendNodeId });
  try {
    const { result, exceptionDetails } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: `function (selector) { return (${action})(this.querySelector(selector)); }`,
      arguments: [{ value: selector }],
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  } finally {
    await cdp.send('Runtime.releaseObject', { objectId: object.objectId });
  }
}

async function waitForShare(cdp, selector, predicate) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await withShareRoot(cdp, selector, predicate)) return;
    await delay(50);
  }
  assert.fail(`分享弹窗条件未达成 ${selector}`);
}

test('分享重试仅发送给明确失败的联系人并保留成功记录', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context } = extension;
  await context.addCookies([
    { name: 'DedeUserID', value: '1001', url: videoUrl },
    { name: 'bili_jct', value: 'test-csrf', url: videoUrl },
  ]);
  await context.route('https://www.bilibili.com/**', (route) => route.fulfill({
    contentType: 'text/html; charset=utf-8', body: fixture,
  }));
  const attempts = [];
  const cors = {
    'access-control-allow-origin': 'https://www.bilibili.com',
    'access-control-allow-credentials': 'true',
  };
  await context.route(/^https:\/\/api(?:\.vc)?\.bilibili\.com\//, async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let body = { code: 0, data: {} };
    if (path.endsWith('/get_sessions')) {
      body.data.session_list = ['201', '202', '203'].map((mid) => ({
        session_type: 1, talker_id: mid, account_info: { name: `测试用户 ${mid}` },
      }));
    }
    if (path.endsWith('/followings')) {
      const pageNumber = Number(url.searchParams.get('pn'));
      const rows = pageNumber === 1 ? Array.from({ length: 20 }, (_, i) => 401 + i) : [421];
      body.data = { total: 21, list: rows.map((mid) => ({ mid, uname: `关注 ${mid}` })) };
    }
    if (path.endsWith('/followings/search') && url.searchParams.get('name') === '关键词') {
      body.data = { total: 1, list: [{ mid: 901, uname: '关键词好友' }] };
    }
    if (path.endsWith('/send_msg')) {
      const form = new URLSearchParams(route.request().postData());
      const receiver = form.get('msg[receiver_id]');
      const message = JSON.parse(form.get('msg[content]')).content;
      attempts.push({ receiver, message });
      if (receiver === '202' && attempts.filter(({ receiver: id }) => id === '202').length === 1) {
        body = { code: -400, message: '明确发送失败' };
      }
      if (receiver === '203') {
        return route.fulfill({ headers: cors, status: 503, json: { code: -500 } });
      }
    }
    return route.fulfill({ headers: cors, json: body });
  });

  const page = await context.newPage();
  await page.goto(videoUrl);
  await page.locator(entry).click();
  const cdp = await context.newCDPSession(page);
  await waitForShare(cdp, '[data-mids="201"]', '(item) => !!item');
  for (const mid of ['201', '202', '203']) {
    await withShareRoot(cdp, `[data-mids="${mid}"]`, '(item) => item.click()');
  }
  await withShareRoot(cdp, '#bws-message', '(input) => { input.value = "可选附言"; }');
  await withShareRoot(cdp, '#bws-send', '(button) => button.click()');
  await waitForShare(cdp, '#bws-send', '(button) => !button?.disabled && button?.textContent === "发送 (1)"');
  assert.deepEqual(attempts.map(({ receiver }) => receiver), ['201', '202', '203']);
  assert.equal(attempts[0].message, `测试视频\n${videoUrl}\n\n可选附言`);
  const status = await withShareRoot(cdp, '.toast', '(toast) => toast?.textContent');
  assert.match(status, /明确发送失败/);
  assert.match(status, /请在私信确认 测试用户 203/);
  const sentRow = await withShareRoot(
    cdp,
    '[data-status="sent"]',
    '(item) => item && { disabled: item.getAttribute("aria-disabled"), status: item.querySelector(".user-status")?.textContent, opacity: getComputedStyle(item).opacity }',
  );
  assert.deepEqual(sentRow, { disabled: 'true', status: '已发送', opacity: '1' });
  const uncertainRow = await withShareRoot(
    cdp,
    '[data-status="uncertain"]',
    '(item) => item && { disabled: item.getAttribute("aria-disabled"), status: item.querySelector(".user-status")?.textContent, opacity: getComputedStyle(item).opacity }',
  );
  assert.deepEqual(uncertainRow, { disabled: 'true', status: '待确认', opacity: '1' });

  await withShareRoot(cdp, '#bws-send', '(button) => button.click()');
  await waitForShare(cdp, '.toast', '(toast) => toast?.textContent === "已发送 1 人"');
  assert.deepEqual(attempts.map(({ receiver }) => receiver), ['201', '202', '203', '202']);
  await page.locator(dialog).waitFor({ state: 'detached', timeout: 5000 });

  await page.locator(entry).click();
  await waitForShare(cdp, '[data-mids="202"] .recent-tag', '(tag) => tag?.textContent === "最近转发过"');
  await page.evaluate(() => history.pushState({}, '', '/video/BV2Test12345'));
  await page.locator(dialog).waitFor({ state: 'detached' });
  await page.locator(entry).click();
  await waitForShare(cdp, '[data-mids="202"] .recent-tag', '(tag) => tag?.textContent === "最近转发过"');
  assert.equal(await page.locator(entry).count(), 1);

  await withShareRoot(cdp, '.more-btn', '(button) => button.click()');
  await waitForShare(cdp, '[data-mids="401"]', '(item) => !!item');
  for (let mid = 401; mid <= 411; mid += 1) {
    await withShareRoot(cdp, `[data-mids="${mid}"]`, '(item) => item.click()');
  }
  const sendLabel = await withShareRoot(cdp, '#bws-send', '(button) => button.textContent');
  assert.equal(sendLabel, '发送 (10)');
  await withShareRoot(cdp, '#bws-list', '(list) => { list.scrollTop = list.scrollHeight; }');
  await waitForShare(cdp, '[data-mids="421"]', '(item) => !!item');
  await withShareRoot(cdp, '#bws-search', `(input) => {
    input.value = '关键词';
    input.dispatchEvent(new Event('input'));
  }`);
  await waitForShare(cdp, '[data-mids="901"]', '(item) => item?.textContent === "关键词好友"');
});

test('扩展弹窗支持扫码与切换卡片模式，卡片发送附言并可回退为文本', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context, worker } = extension;
  await context.addCookies([
    { name: 'DedeUserID', value: '1001', url: videoUrl },
    { name: 'bili_jct', value: 'test-csrf', url: videoUrl },
    { name: 'buvid3', value: 'test-buvid', url: videoUrl },
    { name: 'bili_ticket', value: 'test-ticket', url: videoUrl },
    { name: 'test-passport-cookie', value: 'not-forwarded', url: 'https://passport.bilibili.com/' },
  ]);
  const videoState = JSON.stringify({ videoData: {
    bvid: 'BV1Test12345', aid: 987, title: '页面状态 {正文} "卡片"', owner: { name: '测试 UP 主' },
  } });
  await context.route('https://www.bilibili.com/**', (route) => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `${fixture}<script>window.__INITIAL_STATE__ = ${videoState};</script>`,
  }));
  const apiRequests = [];
  const sentText = [];
  await context.route(/^https:\/\/api(?:\.vc)?\.bilibili\.com\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    apiRequests.push(path);
    if (path.endsWith('/send_msg')) {
      const form = new URLSearchParams(route.request().postData());
      sentText.push(JSON.parse(form.get('msg[content]')).content);
    }
    const data = path.endsWith('/get_sessions') ? {
      session_list: [{ session_type: 1, talker_id: '201', account_info: { name: '测试用户' } }],
    } : {};
    return route.fulfill({
      headers: {
        'access-control-allow-origin': 'https://www.bilibili.com',
        'access-control-allow-credentials': 'true',
      },
      json: { code: 0, data },
    });
  });
  let confirmQr = false;
  const tvRequests = [];
  await context.route('https://passport.bilibili.com/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = await request.allHeaders();
    tvRequests.push({ path, origin: headers.origin, cookie: headers.cookie, method: request.method() });
    const form = new URLSearchParams(request.postData());
    const action = path.split('/').at(-1);
    assert.match(form.get('sign'), /^[0-9a-f]{32}$/);
    let json;
    if (action === 'auth_code') {
      json = { code: 0, data: { auth_code: 'demo', url: 'https://bilibili.com/demo-qr' } };
    } else if (action === 'poll') {
      assert.equal(form.get('auth_code'), 'demo');
      json = confirmQr ? { code: 0, data: { mid: 1001, access_token: 'fake-token' } } : { code: -4 };
    } else {
      assert.fail(`Unexpected Passport request ${path}`);
    }
    return route.fulfill({
      headers: { 'access-control-allow-origin': 'https://www.bilibili.com' },
      json,
    });
  });
  await worker.evaluate(() => {
    globalThis.shareCardStatus = '0';
    const fetchOriginal = fetch;
    globalThis.fetch = async (target, ...args) => {
      const url = new URL(target);
      if (url.hostname === 'grpc.biliapi.net') {
        globalThis.shareCardPayload = new TextDecoder().decode(args[0].body);
        return new Response('', { headers: { 'bili-status-code': globalThis.shareCardStatus } });
      }
      if (url.hostname === 'passport.bilibili.com') throw new Error('Passport 需从 B 站视频页请求');
      return fetchOriginal(target, ...args);
    };
  });
  const page = await context.newPage();
  await page.goto(videoUrl);
  await page.locator(entry).waitFor();
  const cdp = await context.newCDPSession(page);
  const sendPopup = (type, payload) => worker.evaluate(async ({ type, payload, videoUrl }) => {
    const [tab] = await chrome.tabs.query({ url: videoUrl });
    const response = await chrome.tabs.sendMessage(tab.id, { channel: 'bili-plus', type, payload });
    if (!response?.ok) throw new Error(response?.error || '设置面板消息未获响应');
    return response.data;
  }, { type, payload, videoUrl });

  const unbound = { loggedIn: true, cardMode: false, bound: false };
  assert.deepEqual(await sendPopup('share.popupSetMode', { enabled: true }), unbound);
  await waitForShare(cdp, '#bws-qr canvas', '(canvas) => canvas?.width === 200');
  await withShareRoot(cdp, '#bws-bind-back', '(button) => button.click()');
  await page.locator(dialog).waitFor({ state: 'detached' });
  assert.deepEqual(await sendPopup('share.popupStatus'), unbound);

  await sendPopup('share.popupBind');
  await waitForShare(cdp, '#bws-qr canvas', '(canvas) => canvas?.width === 200');
  confirmQr = true;
  await page.locator(dialog).waitFor({ state: 'detached', timeout: 5000 });
  assert.deepEqual(await sendPopup('share.popupStatus'), { loggedIn: true, cardMode: false, bound: true });
  assert.deepEqual(await sendPopup('share.popupSetMode', { enabled: true }), {
    loggedIn: true, cardMode: true, bound: true,
  });
  assert.equal(tvRequests.filter(({ path }) => path.endsWith('/auth_code')).length, 2);
  assert.ok(tvRequests.some(({ path }) => path.endsWith('/poll')));
  for (const { path, origin, cookie, method } of tvRequests) {
    assert.match(path, /^\/x\/passport-tv-login\/qrcode\/(auth_code|poll)$/);
    assert.equal(origin, 'https://www.bilibili.com');
    assert.equal(method, 'POST');
    assert.equal(cookie, undefined);
  }

  await page.locator(entry).click();
  await waitForShare(cdp, '[data-mids="201"]', '(item) => !!item');
  await withShareRoot(cdp, '[data-mids="201"]', '(item) => item.click()');
  await withShareRoot(cdp, '#bws-message', '(input) => { input.value = "卡片附言"; }');
  await withShareRoot(cdp, '#bws-send', '(button) => button.click()');
  await waitForShare(cdp, '.toast', '(toast) => toast?.textContent === "已发送 1 人"');
  const payload = await worker.evaluate(() => globalThis.shareCardPayload);
  assert.match(payload, /"id":987/);
  assert.match(payload, /页面状态 \{正文\}/);
  assert.equal(apiRequests.some((path) => path.endsWith('/view')), false);
  assert.deepEqual(sentText, ['卡片附言']);

  await withShareRoot(cdp, '#bws-close', '(button) => button.click()');
  await page.locator(dialog).waitFor({ state: 'detached' });
  await worker.evaluate(() => { globalThis.shareCardStatus = '-404'; });
  await page.locator(entry).click();
  await waitForShare(cdp, '[data-mids="201"]', '(item) => !!item');
  await withShareRoot(cdp, '[data-mids="201"]', '(item) => item.click()');
  await withShareRoot(cdp, '#bws-send', '(button) => button.click()');
  await waitForShare(cdp, '.toast', '(toast) => toast?.textContent.includes("1 人改为文本分享")');
  assert.deepEqual(sentText, ['卡片附言', `页面状态 {正文} "卡片"\n${videoUrl}`]);
});
