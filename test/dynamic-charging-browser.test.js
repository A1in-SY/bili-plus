import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchExtension } from './browser.js';

const oid = '1249226680156815381';
const contentText = '来自测试UP哔哩哔哩动态： 这是实际充电内容 <img src=x onerror=alert(1)> https://b23.tv/AbC123';

function blockedCard(id, text) {
  return `<div class="bili-dyn-list__item" data-did="${id}">
    <div class="bili-dyn-item"><div class="bili-dyn-item__main">
      <div class="bili-dyn-item__body">
        <div class="bili-dyn-content"></div>
        <div class="dyn-blocked-mask">
          <span class="dyn-blocked-mask__msg-desc">${text}</span>
        </div>
      </div>
    </div></div>
  </div>`;
}

const feedFixture = `<!doctype html><meta charset="utf-8"><title>动态夹具</title>
<main class="bili-dyn-list"><div class="bili-dyn-list__items">
  ${blockedCard(oid, '高档充电专属动态\n加入当前UP主的30元档包月充电即可解锁观看')}
</div></main>`;

const opusFixture = `<!doctype html><meta charset="utf-8"><title>图文夹具</title>
<main class="opus">
  <h1 class="opus-module-title__text">充电专属标题</h1>
  <div class="dyn-blocked-mask">
    <span class="dyn-blocked-mask__msg-desc">高档充电专属动态\n加入当前UP主的30元档包月充电即可解锁观看</span>
  </div>
</main>`;

async function mockShareApi(worker) {
  await worker.evaluate((text) => {
    globalThis.__chargingCalls = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      if (String(url).includes('/x/share/click')) {
        globalThis.__chargingCalls.push(String(options?.body || ''));
        return new Response(JSON.stringify({
          code: 0,
          data: {
            content: text,
            link: 'https://b23.tv/AbC123',
            picture: 'http://i0.hdslb.com/bfs/new_dyn/fixture.png@160w_160h_1e_1c_!enable-zoom',
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return realFetch(url, options);
    };
  }, contentText);
}

test('动态流内联展示充电专属实际内容，安全渲染并可通过开关关闭', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context, worker, extensionId } = extension;
  await mockShareApi(worker);
  await context.route('https://t.bilibili.com/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: feedFixture }));

  const page = await context.newPage();
  await page.goto('https://t.bilibili.com/');
  const panel = page.locator('.bili-plus-charging[data-state="ready"]');
  await panel.waitFor();
  assert.equal(await panel.locator('.bili-plus-charging__status').isVisible(), false);
  assert.equal(await panel.getAttribute('data-context'), 'feed');
  assert.equal(await panel.locator('.bili-plus-charging__text').textContent(), '这是实际充电内容 <img src=x onerror=alert(1)>');
  assert.equal(await panel.locator('.bili-plus-charging__text img').count(), 0);
  assert.equal(await panel.locator('.bili-plus-charging__image').getAttribute('src'), 'https://i0.hdslb.com/bfs/new_dyn/fixture.png');
  assert.equal(await panel.locator('.bili-plus-charging__media').getAttribute('href'), 'https://i0.hdslb.com/bfs/new_dyn/fixture.png');
  assert.equal(await panel.locator('.bili-plus-charging__link').getAttribute('href'), 'https://b23.tv/AbC123');
  assert.equal(await panel.locator('.bili-plus-charging__link-url').textContent(), 'b23.tv/AbC123');

  const calls = await worker.evaluate(() => globalThis.__chargingCalls);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /oid=1249226680156815381/);
  assert.match(calls[0], /share_channel=SINA/);
  assert.match(calls[0], /share_id=dt\.dt-detail\.0\.0\.pv/);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.locator('#tab-dynamic').click();
  await popup.locator('#charging-content-enabled:checked:enabled').waitFor();
  await popup.locator('#charging-content-enabled').uncheck();
  await popup.locator('#feedback').filter({ hasText: '已保存' }).waitFor();
  await page.reload();
  await page.locator('.bili-dyn-list__item').waitFor();
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.bili-plus-charging').count(), 0);
});

test('个人动态详情页同样识别充电付费墙并展示内容', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context, worker } = extension;
  await mockShareApi(worker);
  await context.route('https://www.bilibili.com/opus/**', (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: opusFixture }));

  const page = await context.newPage();
  await page.goto(`https://www.bilibili.com/opus/${oid}`);
  const panel = page.locator('.bili-plus-charging[data-state="ready"]');
  await panel.waitFor();
  assert.equal(await panel.locator('.bili-plus-charging__status').isVisible(), false);
  assert.equal(await panel.getAttribute('data-context'), 'detail');
  assert.equal(await panel.locator('.bili-plus-charging__text').textContent(), '这是实际充电内容 <img src=x onerror=alert(1)>');
  assert.equal(await panel.locator('.bili-plus-charging__text img').count(), 0);
  assert.equal(await panel.locator('.bili-plus-charging__image').getAttribute('src'), 'https://i0.hdslb.com/bfs/new_dyn/fixture.png');
});
