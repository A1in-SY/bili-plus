import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchExtension } from './browser.js';

const resultId = '1278976011655970819';
const feed = 'https://t.bilibili.com/';
const space = 'https://space.bilibili.com/17';
const ownResult = '恭喜 <a href="#winner">@示例一</a><a href="#winner-2">@示例二</a> 等10位同学中奖，已私信通知，详情请点击抽奖查看。';
const olderResult = '恭喜 <a href="#winner">@示例同学</a> 中奖, 已私信通知, 详情请点击互动抽奖查看.';
const show = '抽奖结果 · 展开';
const hide = '收起抽奖结果';

function description(kind, own, html) {
  return `<div class="bili-dyn-content__${kind}__desc" data-module="desc" data-orig="${own ? 0 : 1}">
    <div class="bili-rich-text"><div class="bili-rich-text__content">${html}</div></div>
  </div>`;
}

function forward(content, original) {
  return `${description('forw', true, content)}
    <div class="bili-dyn-content__orig reference">${description('orig', false, original)}</div>`;
}

function own(content) {
  return `<div class="bili-dyn-content__orig">${description('orig', true, content)}</div>`;
}

function card(id, content, exposeId = true) {
  return `<div class="bili-dyn-list__item" data-fixture-id="${id}" ${exposeId ? `data-did="${id}"` : ''}>
    <div class="bili-dyn-item"><div class="bili-dyn-item__main">
      <header class="bili-dyn-item__header">作者 <time>昨天</time></header>
      <div class="bili-dyn-item__body"><div class="bili-dyn-content">${content}</div></div>
      <footer class="bili-dyn-item__footer"><button type="button">点赞</button></footer>
    </div></div>
    <aside class="bili-dyn-item__panel">${description('orig', true, olderResult)}</aside>
  </div>`;
}

const result = forward(ownResult, '原帖中的抽奖参与方式');
const fixture = `<!doctype html><meta charset="utf-8"><title>动态夹具</title>
<main class="bili-dyn-list"><div class="bili-dyn-list__items">
  ${card(resultId, result, false)}
  ${card('20', own('转发参与互动抽奖，中奖后会私信通知。'))}
  ${card('21', forward('随手转发', olderResult))}
  ${card('22', own('抽奖结果公布，中奖名单如下。'))}
  ${card('23', own(`${olderResult}<button class="bili-rich-text__action">展开</button>`))}
</div></main>
<script>
  window.attachCardId = (card, id) => {
    card.querySelector('.bili-dyn-item').__vue__ = { $props: { data: { id_str: id } } };
  };
  window.attachCardId(document.querySelector('[data-fixture-id="${resultId}"]'), '${resultId}');
</script>`;

const cardAt = (page, id = resultId) => page.locator(`[data-fixture-id="${id}"]`);
const bodyOf = (item) => item.locator('.bili-dyn-item__body');
const toggle = (item, name = show) => item.getByRole('button', { name, exact: true });

async function serveFixture(context) {
  await context.route(/^https:\/\/(?:t|space)\.bilibili\.com\//, (route) =>
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }));
}

async function appendCard(page, id, content = result) {
  await page.locator('.bili-dyn-list__items').evaluate((list, html) => {
    list.insertAdjacentHTML('beforeend', html);
  }, card(id, content, false));
}

test('动态流折叠官方模板，保留原始正文节点与卡片互动，并处理滚动加载与卡片复用', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context } = extension;
  await serveFixture(context);
  const apiRequests = [];
  context.on('request', (request) => {
    if (['xhr', 'fetch'].includes(request.resourceType())) apiRequests.push(request.url());
  });
  const page = await context.newPage();
  await page.goto(feed);
  const item = cardAt(page);
  await toggle(item).waitFor();
  assert.equal(await bodyOf(item).isVisible(), false);
  assert.equal(await toggle(item).getAttribute('aria-expanded'), 'false');
  assert.equal(await item.locator('header').isVisible(), true);
  assert.equal(await item.getByRole('button', { name: '点赞' }).isVisible(), true);
  for (const id of ['20', '21', '22']) {
    const ignored = cardAt(page, id);
    assert.equal(await bodyOf(ignored).isVisible(), true);
    assert.equal(await toggle(ignored).count(), 0);
  }
  await toggle(cardAt(page, '23')).waitFor();
  assert.equal(await bodyOf(cardAt(page, '23')).isVisible(), false);

  await bodyOf(item).evaluate((body) => { window.originalBody = body; });
  await toggle(item).focus();
  await toggle(item).press('Enter');
  await item.getByText('原帖中的抽奖参与方式').waitFor();
  assert.equal(await toggle(item, hide).getAttribute('aria-expanded'), 'true');
  assert.equal(await bodyOf(item).evaluate((body) => window.originalBody === body), true);
  await toggle(item, hide).click();
  await bodyOf(item).waitFor({ state: 'hidden' });
  await toggle(item).click();

  await appendCard(page, '24');
  await toggle(cardAt(page, '24')).waitFor();
  assert.equal(await bodyOf(cardAt(page, '24')).isVisible(), false);
  await item.evaluate((node, html) => {
    const template = document.createElement('template');
    template.innerHTML = html;
    const replacement = template.content.firstElementChild;
    window.attachCardId(replacement, node.dataset.fixtureId);
    node.replaceWith(replacement);
  }, card(resultId, result, false));
  await toggle(item, hide).waitFor();
  assert.equal(await bodyOf(item).isVisible(), true);

  await item.evaluate((node) => {
    node.dataset.fixtureId = '25';
    node.dataset.did = '25';
  });
  const reused = cardAt(page, '25');
  await toggle(reused).waitFor();
  await bodyOf(reused).waitFor({ state: 'hidden' });
  assert.equal(await toggle(reused).count(), 1);
  await reused.locator('.bili-dyn-content__forw__desc .bili-rich-text__content').evaluate((description) => {
    description.textContent = '转发原帖参与互动抽奖';
  });
  await toggle(reused).waitFor({ state: 'detached' });
  assert.equal(await bodyOf(reused).isVisible(), true);
  assert.deepEqual(apiRequests, []);
});

test('只在动态流和空间动态列表生效，工具栏开关刷新后应用', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context, extensionId } = extension;
  await serveFixture(context);
  const page = await context.newPage();
  await page.goto(space);
  await bodyOf(cardAt(page)).waitFor();
  await page.evaluate(() => history.pushState({}, '', '/17/dynamic'));
  await toggle(cardAt(page)).waitFor();
  await bodyOf(cardAt(page)).waitFor({ state: 'hidden' });
  await page.evaluate(() => history.pushState({}, '', '/17/video'));
  await toggle(cardAt(page)).waitFor({ state: 'detached' });
  await bodyOf(cardAt(page)).waitFor();
  await page.goto(`${space}/dynamic`);
  await toggle(cardAt(page)).waitFor();
  await bodyOf(cardAt(page)).waitFor({ state: 'hidden' });

  const details = await context.newPage();
  await details.goto(feed + resultId);
  await bodyOf(cardAt(details)).waitFor();
  await assert.rejects(toggle(cardAt(details)).waitFor({ timeout: 500 }), { name: 'TimeoutError' });

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.locator('#tab-dynamic').click();
  await popup.locator('#lottery-result-enabled:checked:enabled').waitFor();
  await popup.locator('#lottery-result-enabled').uncheck();
  await popup.locator('#feedback').filter({ hasText: '已保存' }).waitFor();
  await bodyOf(cardAt(page)).waitFor({ state: 'hidden' });
  await page.reload();
  await bodyOf(cardAt(page)).waitFor();
  await assert.rejects(toggle(cardAt(page)).waitFor({ timeout: 500 }), { name: 'TimeoutError' });
  await popup.reload();
  await popup.locator('#tab-dynamic').click();
  await popup.locator('#lottery-result-enabled:not(:checked):enabled').waitFor();
});
