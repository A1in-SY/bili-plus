import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchExtension } from './browser.js';

const videoUrl = 'https://www.bilibili.com/video/BVFixture';
const listUrl = 'https://www.bilibili.com/list/100?bvid=BVFixture';
const imUrl = 'https://message.bilibili.com/#/whisper/mid21';
const navUrl = 'https://api.bilibili.com/x/web-interface/nav';
const cdnUrl = 'https://aisubtitle.hdslb.com/fixture.json';
const grpcUrl = 'https://grpc.biliapi.net/bilibili.im.interface.v1.ImInterface/SendMsg';
const tvPrefix = 'https://passport.bilibili.com/x/passport-tv-login/qrcode/';

function contentRequest(worker, url, type, payload) {
  return worker.evaluate(async ({ url, type, payload }) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((item) => item.url === url);
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (type, payload) => chrome.runtime.sendMessage({ channel: 'bili-plus', type, payload }),
      args: [type, payload ?? null],
    });
    return execution.result;
  }, { url, type, payload });
}

test('工具栏设置保存后可重开读取，各功能开关独立', async (t) => {
  const browser = await launchExtension(t);
  if (!browser) return;
  const { context, extensionId } = browser;
  const popup = await context.newPage();
  const url = `chrome-extension://${extensionId}/popup.html`;
  await popup.goto(url);
  for (const [tab, ids] of [
    ['general', ['ip-enabled', 'comment-ip-enabled', 'space-ip-enabled', 'hover-card-ip-enabled', 'content-ip-enabled']],
    ['video', ['share-enabled', 'subtitle-enabled']],
    ['dynamic', ['charging-content-enabled', 'lottery-result-enabled']],
    ['im', ['im-quote-enabled', 'im-image-enabled', 'im-video-card-enabled']],
  ]) {
    await popup.locator(`#tab-${tab}`).click();
    for (const id of ids) {
      await popup.locator(`#${id}:checked:enabled`).waitFor();
    }
  }
  await popup.locator('#tab-video').click();
  await popup.locator('#subtitle-enabled').uncheck();
  await popup.locator('#feedback').filter({ hasText: '已保存' }).waitFor();
  await popup.reload();
  await popup.locator('#subtitle-enabled:not(:checked):enabled').waitFor();
  assert.equal(await popup.locator('#share-enabled').isChecked(), true);
  await popup.locator('#tab-dynamic').click();
  assert.equal(await popup.locator('#lottery-result-enabled').isChecked(), true);
  await popup.locator('#tab-im').click();
  assert.equal(await popup.locator('#im-quote-enabled').isChecked(), true);
  assert.equal(await popup.locator('#im-image-enabled').isChecked(), true);
  assert.equal(await popup.locator('#im-video-card-enabled').isChecked(), true);
  await popup.locator('#tab-general').click();
  assert.equal(await popup.locator('#ip-enabled').isChecked(), true);
  assert.equal(await popup.locator('#comment-ip-enabled').isChecked(), true);
  assert.equal(await popup.locator('#space-ip-enabled').isChecked(), true);
  assert.equal(await popup.locator('#hover-card-ip-enabled').isChecked(), true);
  assert.equal(await popup.locator('#content-ip-enabled').isChecked(), true);
});

test('后台限制特权请求，按账号绑定和存储，并区分卡片失败与状态未知', async (t) => {
  const browser = await launchExtension(t);
  if (!browser) return;
  const { context, worker, extensionId } = browser;
  await context.route('https://www.bilibili.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Bili Plus fixture</title>' }));
  await context.route('https://message.bilibili.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Bili Plus IM fixture</title>' }));
  await context.addCookies([
    { name: 'DedeUserID', value: '17', url: videoUrl },
    { name: 'bili_jct', value: 'fixture', url: videoUrl },
  ]);
  const video = await context.newPage();
  await video.goto(videoUrl);
  const list = await context.newPage();
  await list.goto(listUrl);
  const im = await context.newPage();
  await im.goto(imUrl);
  const call = (type, payload, url = videoUrl) => contentRequest(worker, url, type, payload);

  await worker.evaluate(() => {
    globalThis.fixture = { calls: [], qrCalls: [], cardStatus: '0' };
    globalThis.fetch = async (url, options) => {
      if (url.startsWith('https://passport.bilibili.com/x/passport-tv-login/qrcode/')) {
        const path = new URL(url).pathname;
        const body = options.body instanceof URLSearchParams ? options.body.toString() : String(options.body || '');
        fixture.qrCalls.push({ path, credentials: options.credentials, body });
        if (fixture.qrCalls.length === 1) return new Response(null, { status: 412 });
        const data = path.endsWith('/auth_code')
          ? { auth_code: 'fixture', url: 'https://www.bilibili.com/qr-fixture' }
          : { mid: 17, access_token: 'fixture-access-key' };
        return Response.json({ code: 0, data });
      }
      fixture.calls.push({
        url, credentials: options.credentials,
        framed: options.body instanceof Uint8Array && options.body[0] === 0,
      });
      if (url.startsWith('https://grpc.biliapi.net/')) {
        if (fixture.cardStatus === 'network-error') throw new TypeError('fixture network failure');
        if (fixture.cardStatus === 'deadline') return new Response(null, { headers: { 'grpc-status': '4' } });
        return new Response(null, { headers: { 'bili-status-code': fixture.cardStatus } });
      }
      return Response.json({ code: 0 });
    };
  });

  assert.equal((await call('subtitle.fetch', { url: navUrl })).ok, true);
  assert.equal((await call('subtitle.fetch', { url: cdnUrl }, listUrl)).ok, true);
  assert.equal((await call('subtitle.fetch', { url: 'https://api.bilibili.com/x/relation/followings' })).ok, false);
  assert.equal((await call('subtitle.fetch', { url: 'https://hdslb.com.example.invalid/fixture.json' })).ok, false);
  assert.equal((await call('share.state', { uid: 17 }, listUrl)).ok, false);
  assert.equal((await call('share.setCardMode', { uid: 17, enabled: false }, imUrl)).ok, false);
  assert.equal((await call('share.updateHistory', { uid: 17, targets: [] }, imUrl)).ok, false);
  assert.equal((await call('subtitle.fetch', { url: navUrl }, imUrl)).ok, false);
  assert.equal((await call('card.status')).ok, false);
  assert.equal((await call('card.status', null, imUrl)).ok, false);
  assert.equal((await call('settings.set', { key: 'shareEnabled', value: false })).ok, false);
  assert.deepEqual(await worker.evaluate(() => fixture.calls.map((item) => item.credentials)), ['include', 'omit']);

  const { data: mismatched } = await call('share.qrStart', { uid: 18 });
  const mismatch = await call('share.qrPoll', { uid: 18, sessionId: mismatched.sessionId });
  assert.equal(mismatch.data.status, 'failed');
  assert.match(mismatch.data.error, /不一致/);
  const qrRequests = await worker.evaluate(() => fixture.qrCalls);
  assert.deepEqual(qrRequests.map(({ credentials, path }) => [credentials, path.split('/').at(-1)]), [
    ['omit', 'auth_code'],
    ['omit', 'auth_code'],
    ['omit', 'poll'],
  ]);
  const [firstClient, secondClient, pollingClient] = qrRequests.map(({ body }) => new URLSearchParams(body).get('appkey'));
  assert.notEqual(firstClient, secondClient);
  assert.equal(secondClient, pollingClient);
  const { data: qr } = await call('share.qrStart', { uid: 17 });
  assert.deepEqual((await call('share.qrPoll', { uid: 17, sessionId: qr.sessionId })).data, { status: 'bound' });
  assert.deepEqual((await call('share.state', { uid: 17 })).data, {
    recentSends: [], combo: null, cardMode: false, bound: true,
  });
  assert.equal(JSON.stringify(await call('share.state', { uid: 17 })).includes('fixture-access-key'), false);

  const [extensionStorageVisible] = await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async () => {
        try {
          return !!(await chrome.storage.local.get('card:17'))['card:17'];
        } catch {
          return false;
        }
      },
    });
  }, videoUrl);
  assert.equal(extensionStorageVisible.result, false);
  assert.equal((await call('share.setCardMode', { uid: 17, enabled: true })).data.cardMode, true);

  await Promise.all([21, 22].map((mid) => call('share.updateHistory', {
    uid: 17, targets: [{ mid, name: `fixture ${mid}` }],
  })));
  const { data: state } = await call('share.state', { uid: 17 });
  assert.deepEqual(state.recentSends.map((item) => item.mid).sort(), [21, 22]);
  assert.deepEqual((await call('share.state', { uid: 18 })).data.recentSends, []);

  const card = { uid: 17, receiverId: 21, videoInfo: { aid: 1, title: 'fixture' }, buvid: 'fixture', ticket: 'fixture' };
  assert.deepEqual((await call('share.state', { uid: 17 }, imUrl)).data, { bound: true });
  assert.deepEqual((await call('share.sendCard', card, imUrl)).data, { success: true });
  assert.deepEqual((await call('share.sendCard', card)).data, { success: true });
  const cardRequests = await worker.evaluate(() => fixture.calls.filter((item) => item.framed));
  assert.deepEqual(cardRequests, [
    { url: grpcUrl, credentials: 'omit', framed: true },
    { url: grpcUrl, credentials: 'omit', framed: true },
  ]);
  const rules = await worker.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  assert.deepEqual(
    rules.map((rule) => ({ urlFilter: rule.condition.urlFilter, initiators: rule.condition.initiatorDomains }))
      .sort((a, b) => a.urlFilter.localeCompare(b.urlFilter)),
    [
      { urlFilter: `|${grpcUrl}|`, initiators: [extensionId] },
      { urlFilter: `|${tvPrefix}`, initiators: [extensionId] },
    ],
  );

  await worker.evaluate(() => { fixture.cardStatus = 'network-error'; });
  assert.equal((await call('share.sendCard', card)).data.uncertain, true);
  await worker.evaluate(() => { fixture.cardStatus = 'deadline'; });
  assert.equal((await call('share.sendCard', card)).data.uncertain, true);
  await worker.evaluate(() => { fixture.cardStatus = '-663'; });
  assert.equal((await call('share.sendCard', card)).data.authError, true);
  const { data: expired } = await call('share.state', { uid: 17 });
  assert.equal(expired.bound, false);
  assert.equal(expired.cardMode, true);
});
