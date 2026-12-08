import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { launchExtension } from './browser.js';

const bvid = 'BV1Q541177zX';
const videoUrl = `https://www.bilibili.com/video/${bvid}?p=2`;
const collectionUrl = `https://www.bilibili.com/list/100?bvid=${bvid}&p=2`;
const subtitleUrl = 'https://aisubtitle.hdslb.com/bfs/subtitle/fixture.json';
const fixture = `<!doctype html>
<meta charset="utf-8">
<title>测试视频</title>
<style>
  .bpx-player-container { width: 640px; height: 400px; position: relative; }
  .bpx-player-ctrl-subtitle-menu { position: absolute; right: 32px; bottom: 32px; width: 130px; background: #262626; color: white; }
  .bpx-player-ctrl-subtitle-setting { height: 32px; }
</style>
<div class="bpx-player-container">
  <div class="bpx-player-ctrl-subtitle-menu bui-panel">
    <div class="bui-panel-wrap"><div class="bui-panel-move">
      <div class="bui-panel-item bui-panel-item-active" style="height: 32px">
        <div class="bpx-player-ctrl-subtitle-setting">字幕设置</div>
      </div>
    </div></div>
  </div>
</div>
<script>
  const pages = [{ page: 1, cid: 101, part: '第一段' }, { page: 2, cid: 202, part: '第二段' }];
  window.__INITIAL_STATE__ = { bvid: '${bvid}', videoData: { bvid: '${bvid}', title: document.title, pages } };
  window.nativeReads = 0;
  window.player = {
    getManifest() {
      const p = Number(new URL(location.href).searchParams.get('p')) || 1;
      return { bvid: '${bvid}', cid: pages[p - 1].cid, p };
    },
    async fetch(kind) {
      if (kind !== 1) throw new Error('unexpected player query');
      window.nativeReads++;
      const { bvid, cid } = this.getManifest();
      if (window.nativeReads > 1) await new Promise((resolve) => { window.finishNativeRead = resolve; });
      return { code: 0, data: { bvid, cid, subtitle: { subtitles: [{ lan: 'zh', lan_doc: '中文', subtitle_url: '${subtitleUrl}' }] } } };
    },
  };
</script>`;

test('视频与合集字幕菜单读取当前分 P，导出 SRT 和 TXT，支持切换分 P 与关闭设置', async (t) => {
  const extension = await launchExtension(t);
  if (!extension) return;
  const { context, extensionId } = extension;
  await context.route(/^https:\/\/www\.bilibili\.com\/(video|list)\//, (route) => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: fixture,
  }));
  let bodyRequests = 0;
  await context.route(subtitleUrl, (route) => {
    bodyRequests++;
    return route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { body: [{ from: 0.5, to: 1.25, content: '你好，B 站！' }] },
    });
  });

  const page = await context.newPage();
  await page.goto(videoUrl);
  const trigger = page.getByRole('button', { name: '导出字幕', exact: true });
  const dialog = page.getByRole('dialog', { name: '导出字幕' });
  await trigger.click();
  await dialog.getByRole('button', { name: '导出中文 SRT' }).waitFor();
  assert.equal(await dialog.locator('.bse-meta').textContent(), '1 条字幕');
  assert.equal(await page.evaluate(() => window.nativeReads), 1);

  const expectedFiles = [
    ['SRT', '1\n00:00:00,500 --> 00:00:01,250\n你好，B 站！\n'],
    ['TXT', '你好，B 站！\n'],
  ];
  for (const [format, content] of expectedFiles) {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: `导出中文 ${format}` }).click(),
    ]);
    assert.equal(download.suggestedFilename(), `测试视频_第二段_中文.${format.toLowerCase()}`);
    assert.equal(await readFile(await download.path(), 'utf8'), content);
  }
  assert.equal(bodyRequests, 1);

  await dialog.press('Escape');
  await trigger.click();
  await page.waitForFunction(() => typeof window.finishNativeRead === 'function');
  await page.evaluate(() => {
    history.pushState({}, '', '?p=1');
    window.finishNativeRead();
  });
  await dialog.waitFor({ state: 'detached' });

  await page.goto(collectionUrl);
  await trigger.click();
  await dialog.getByRole('button', { name: '导出中文 SRT' }).waitFor();
  assert.equal(await page.evaluate(() => window.nativeReads), 1);

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.waitForFunction(() => document.getElementById('subtitle-enabled').checked);
  await popup.locator('#subtitle-enabled').uncheck();
  await popup.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings?.subtitleEnabled === false);
  await page.reload();
  await page.getByText('字幕设置', { exact: true }).waitFor();
  await assert.rejects(trigger.waitFor({ state: 'attached', timeout: 750 }), { name: 'TimeoutError' });
});
