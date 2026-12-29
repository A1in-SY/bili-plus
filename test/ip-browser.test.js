import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchExtension } from './browser.js';

const videoFixture = `<!doctype html><meta charset="utf-8"><title>视频 IP 夹具</title>
<div class="video-info-detail-list">
  <div class="pubdate-ip item">
    <div class="pubdate-ip-text">2026-12-29 12:00:00</div>
  </div>
</div>
<div id="comments-mount"></div>
<script>
  class ActionButtonsRenderer extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this.shadowRoot.innerHTML = '<div style="display:flex;align-items:center"><div id="pubdate" style="margin-right:16px">3小时前</div><button>赞</button></div>';
    }
    update() {}
  }
  customElements.define('bili-comment-action-buttons-renderer', ActionButtonsRenderer);
  const el = document.createElement('bili-comment-action-buttons-renderer');
  el.data = { reply_control: { location: 'IP属地：江苏' } };
  document.getElementById('comments-mount').append(el);
  el.update();
</script>`;

const spaceFixture = `<!doctype html><meta charset="utf-8"><title>空间 IP 夹具</title>
<header id="biliMainHeader"></header>
<div id="app">
  <div class="upinfo header-upinfo">
    <div class="upinfo__main">
      <div class="upinfo-detail">
        <div class="upinfo-detail__top">
          <div class="nickname">测试UP</div>
        </div>
      </div>
    </div>
  </div>
</div>`;

const opusFixture = `<!doctype html><meta charset="utf-8"><title>专栏 IP 夹具</title>
<script>
  window.__INITIAL_STATE__ = { detail: { basic: { article_type: 0, rid_str: '54601776' } } };
</script>
<div class="opus-module-author__pub">2026-12-29 10:00</div>`;

test('评论区、视频详情页与专栏文章按与 App 一致的文案渲染 IP 属地', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context, worker, extensionId } = extension;

  await worker.evaluate(() => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const target = String(url);
      if (target.startsWith('https://app.bilibili.com/x/v2/view')) {
        return Response.json({ code: 0, data: { pub_location: '上海' } });
      }
      if (target.startsWith('https://api.bilibili.com/x/article/viewinfo')) {
        return Response.json({ code: 0, data: { location: '广东' } });
      }
      return realFetch(url, options);
    };
  });

  await context.route('https://www.bilibili.com/video/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: videoFixture }));
  await context.route('https://www.bilibili.com/opus/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: opusFixture }));

  const videoPage = await context.newPage();
  await videoPage.goto('https://www.bilibili.com/video/BV1QE1ZzLEP7/');
  await videoPage.locator('[data-bili-plus-video-ip]').waitFor();
  assert.equal(await videoPage.locator('[data-bili-plus-video-ip]').getAttribute('data-bili-plus-video-ip'), 'IP属地：上海');
  const commentIp = await videoPage.evaluate(() =>
    document.querySelector('bili-comment-action-buttons-renderer')?.shadowRoot
      ?.querySelector('[data-bili-plus-ip="comment"]')?.textContent || '',
  );
  assert.equal(commentIp, 'IP属地：江苏');

  const opusPage = await context.newPage();
  await opusPage.goto('https://www.bilibili.com/opus/123456');
  await opusPage.locator('[data-bili-plus-article-ip]').waitFor();
  assert.equal(await opusPage.locator('[data-bili-plus-article-ip]').getAttribute('data-bili-plus-article-ip'), 'IP属地：广东');

  // 通过弹窗关闭评论区 IP 后生效
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.locator('#tab-general').click();
  await popup.locator('#ip-enabled:checked:enabled').waitFor();
  await popup.locator('#comment-ip-enabled:checked:enabled').waitFor();
  await popup.locator('#comment-ip-enabled').uncheck();
  await popup.locator('#feedback').filter({ hasText: '已保存' }).waitFor();
  await videoPage.reload();
  await videoPage.locator('[data-bili-plus-video-ip]').waitFor();
  const commentIpAfterOff = await videoPage.evaluate(() =>
    document.querySelector('bili-comment-action-buttons-renderer')?.shadowRoot
      ?.querySelector('[data-bili-plus-ip="comment"]')?.textContent || '',
  );
  assert.equal(commentIpAfterOff, '');

  // 关闭总开关后视频发布属地也一并关闭
  await popup.locator('#ip-enabled').uncheck();
  await popup.locator('#ip-subpanel[hidden]').waitFor({ state: 'attached' });
  await videoPage.reload();
  await videoPage.locator('.pubdate-ip-text').waitFor();
  await videoPage.waitForTimeout(400);
  assert.equal(await videoPage.locator('[data-bili-plus-video-ip]').count(), 0);
});

test('个人主页未绑定 App 授权时完全静默，绑定后展示 IP 属地', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context, worker } = extension;

  await worker.evaluate(() => {
    globalThis.__spaceIpCalls = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      if (String(url).startsWith('https://app.bilibili.com/x/v2/space')) {
        globalThis.__spaceIpCalls += 1;
        return Response.json({
          code: 0,
          data: { card: { space_tag: [{ type: 'location', title: 'IP属地：浙江' }] } },
        });
      }
      return realFetch(url, options);
    };
  });

  await context.addCookies([
    { name: 'DedeUserID', value: '17', url: 'https://space.bilibili.com/946974' },
    { name: 'bili_jct', value: 'fixture', url: 'https://space.bilibili.com/946974' },
  ]);
  await context.route('https://space.bilibili.com/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: spaceFixture }));

  const page = await context.newPage();
  await page.goto('https://space.bilibili.com/946974');
  await page.waitForTimeout(400);
  assert.equal(await page.locator('[data-bili-plus-ip="space"]').count(), 0);
  assert.equal(await worker.evaluate(() => globalThis.__spaceIpCalls), 0);

  // 写入 App 授权后刷新，应展示 IP 属地
  await worker.evaluate(() => chrome.storage.local.set({
    'card:17': { accountId: '17', accessKey: 'fixture-ak', deviceId: 'dev-fixture' },
  }));
  await page.reload();
  await page.locator('[data-bili-plus-ip="space"]').waitFor();
  assert.equal(await page.locator('[data-bili-plus-ip="space"]').textContent(), 'IP属地：浙江');
  assert.equal(await worker.evaluate(() => globalThis.__spaceIpCalls), 1);
});
