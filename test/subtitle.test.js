import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

// 使用真实的签名、页面读取和导出代码，跳过 DOM 启动监听。
const root = new URL('../src/subtitle/', import.meta.url);
const source = readFileSync(new URL('index.js', root), 'utf8').replace(/^import .*;\n/gm, '');
const loggerSource = readFileSync(new URL('../src/shared/logger.js', import.meta.url), 'utf8').replace(/^export /gm, '');
const md5Source = readFileSync(new URL('md5.js', root), 'utf8').replace('export function', 'function');
const wbiSource = readFileSync(new URL('../src/shared/wbi.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '')
  .replace(/^export /gm, '');
const pageSource = readFileSync(new URL('page.js', root), 'utf8').replace('export async function', 'async function');
const marker = '  // ==================== 启动与 SPA 适配 ====================';
const unitSource = loggerSource + md5Source + wbiSource + pageSource + source.slice(0, source.indexOf(marker)) + `
  globalThis.testAPI = { md5, encWbi, toSrt, toText, readSubtitlePage, resolveTarget,
    apiGet, fetchBody, fetchTracks, getMixinKey };
})();`;

function setup(overrides = {}) {
  const context = vm.createContext({
    TextEncoder, URLSearchParams, URL, AbortController, DOMException,
    setTimeout, clearTimeout, queueMicrotask,
    console: { log() {}, warn() {}, error() {} },
    localStorage: { getItem: () => '0' },
    window: {},
    document: { title: '视频标题', cookie: '', querySelector: () => null },
    location: { pathname: '/video/BV1test', search: '' },
    async request(type, payload) {
      assert.equal(type, 'subtitle.page');
      return structuredClone(await context.readSubtitlePage(payload));
    },
    ...overrides,
  });
  vm.runInContext(unitSource, context);
  return { api: context.testAPI, context };
}

const state = {
  bvid: 'BV1test',
  videoData: { bvid: 'BV1test', title: '视频', pages: [
    { page: 1, cid: 101, part: 'P1' }, { page: 2, cid: 202, part: 'P2' },
  ] },
};

test('WBI 使用的 MD5 和签名保持正确', () => {
  const { api } = setup();
  assert.equal(api.md5('abc'), '900150983cd24fb0d6963f7d28e17f72');
  const signed = api.encWbi({ foo: 114, bar: 514, baz: 1919810 }, 'ea1db124af3c7062474693fa704f4ff8', 1702204169);
  const query = 'bar=514&baz=1919810&foo=114&wts=1702204169';
  const expected = createHash('md5').update(query + 'ea1db124af3c7062474693fa704f4ff8').digest('hex');
  assert.equal(signed, `${query}&w_rid=${expected}`);
});

test('SRT 保留序号、毫秒和空行', () => {
  const { api } = setup();
  assert.equal(api.toSrt([{from:0.5,to:2,content:' 第一行 '},{from:3600,to:3601.01,content:'第二行'}]),
    '1\n00:00:00,500 --> 00:00:02,000\n第一行\n\n2\n01:00:00,000 --> 01:00:01,010\n第二行\n');
});

test('TXT 保留英文词边界及中文连续文本，长停顿分段', () => {
  const { api } = setup();
  assert.equal(api.toText([{from:0,to:1,content:'Hello'},{from:1,to:2,content:'world.'},{from:2,to:3,content:'Next sentence.'}]), 'Hello world. Next sentence.\n');
  assert.equal(api.toText([{from:0,to:1,content:'第一句'},{from:1,to:2,content:'第二句'},{from:5,to:6,content:'第三句'}]), '第一句第二句\n\n第三句\n');
});

test('从页面主世界读取当前分 P', async () => {
  const { api } = setup({ window: { __INITIAL_STATE__: state } });
  assert.equal((await api.readSubtitlePage({ operation: 'target', bvid: 'BV1test', page: 2 })).cid, 202);
  assert.equal(await api.readSubtitlePage({ operation: 'target', bvid: 'BV1other', page: 1 }), null);
});

test('分 P 缺失时不静默导出第一 P', async () => {
  const { api } = setup({
    window:{__INITIAL_STATE__:state},
    location:{pathname:'/video/BV1test',search:'?p=3'},
    fetch:async()=>({ok:true,status:200,json:async()=>({code:0,data:state.videoData})}),
  });
  assert.equal(await api.readSubtitlePage({ operation: 'target', bvid: 'BV1test', page: 3 }), null);
  await assert.rejects(api.resolveTarget(),/未能解析视频 cid/);
});

test('无法确认 BV 号的页面状态不会用于导出', async () => {
  const { api } = setup({ window: { __INITIAL_STATE__: { cid: 999 } } });
  assert.equal(await api.readSubtitlePage({ operation: 'target', bvid: 'BV1test', page: 1 }), null);
});

test('网页请求成功时使用原始响应', async () => {
  const { api } = setup({ fetch: async () => jsonResponse({ code: 0 }), request: () => assert.fail('不应请求扩展后台') });
  assert.equal((await api.apiGet('https://api.bilibili.com/x/web-interface/nav')).code, 0);
});

test('网页请求取消后不回退扩展后台', async () => {
  const { api } = setup({
    fetch:(_url,{signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('取消','AbortError')))),
    request: () => assert.fail('不应请求扩展后台'),
  });
  const controller=new AbortController();
  const pending=api.apiGet('https://api.bilibili.com/x/web-interface/nav',controller.signal);
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
});

test('扩展后台的 HTTP 错误传到导出面板', async () => {
  const { api } = setup({
    fetch: async () => { throw new TypeError('CORS'); },
    request: async () => { throw new Error('HTTP 403'); },
  });
  await assert.rejects(api.apiGet('https://api.bilibili.com/x/web-interface/nav'), /HTTP 403/);
});

test('关闭操作可以停止等待正在进行的扩展后台请求', async () => {
  let started;
  let finish;
  const ready = new Promise((resolve) => { started = resolve; });
  const response = new Promise((resolve) => { finish = resolve; });
  const { api } = setup({
    fetch:async()=>{throw new TypeError('CORS');},
    request: async () => { started(); return response; },
  });
  const controller=new AbortController();
  const pending=api.apiGet('https://api.bilibili.com/x/web-interface/nav',controller.signal);
  await ready;controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  finish({ code: 0 });
});

test('网页请求超时后可由扩展后台完成请求', async () => {
  const { api } = setup({
    setTimeout(callback){return setTimeout(callback,10);},
    fetch:(_url,{signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('timeout','AbortError')))),
    request: async () => ({ code: 0 }),
  });
  assert.equal((await api.apiGet('https://api.bilibili.com/x/web-interface/nav')).code,0);
});

test('空字幕正文按导出失败处理', async () => {
  const { api } = setup({fetch:async()=>({ok:true,status:200,json:async()=>({body:[]})})});
  await assert.rejects(api.fetchBody({subtitle_url:'//aisubtitle.hdslb.com/test.json'}),/字幕内容为空/);
});

const target = { bvid: 'BV1test', cid: 101 };
const track = { lan: 'zh', lan_doc: '中文', subtitle_url: '//aisubtitle.hdslb.com/test' };
const wbiUrls = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png-https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png';
const nativeData = (overrides = {}) => ({ code: 0, data: { ...target, subtitle: { subtitles: [track] }, ...overrides } });
const jsonResponse = (value) => ({ ok: true, status: 200, json: async () => value });
const nativePlayer = (data = nativeData()) => ({ getManifest: () => ({ ...target, p: 1 }), fetch: async () => data });

test('当前播放器标识配合视频状态直接解析，无需请求 view', async () => {
  const { api } = setup({ window: { player: nativePlayer(), __INITIAL_STATE__: state }, fetch: () => assert.fail('不应发起请求') });
  const result = await api.resolveTarget();
  assert.equal(result.cid, 101);
  assert.equal(result.title, '视频');
  assert.equal(result.part, 'P1');
  assert.equal(result.source, 'player.getManifest()');
});

test('播放器匹配当前地址时不使用过期状态的标题和分 P', async () => {
  const { api } = setup({ window: { player: nativePlayer(), __INITIAL_STATE__: { ...state, bvid: 'BVold' } }, fetch: () => assert.fail('不应发起请求') });
  const result = await api.resolveTarget();
  assert.equal(result.title, '视频标题');
  assert.equal(result.part, null);
});

test('播放器仍是前一分 P 时使用页面中匹配的新分 P', async () => {
  const { api } = setup({ window: { player: nativePlayer(), __INITIAL_STATE__: state }, location: { pathname: '/video/BV1test', search: '?p=2' } });
  assert.equal((await api.resolveTarget()).cid, 202);
});

test('读取原生字幕列表不请求 nav 或 wbi/v2，且不修改原始列表', async () => {
  const raw = nativeData();
  const { api } = setup({ window: { player: nativePlayer(raw) }, fetch: () => assert.fail('不应发起请求') });
  const tracks = await api.fetchTracks(target);
  assert.equal(tracks[0].subtitle_url, track.subtitle_url);
  tracks[0].lan_doc = '其他';
  assert.equal(raw.data.subtitle.subtitles[0].lan_doc, '中文');
});

test('原生确认的空字幕列表不重复请求接口', async () => {
  const { api } = setup({ window: { player: nativePlayer(nativeData({ subtitle: { subtitles: [] } })) }, fetch: () => assert.fail('不应发起请求') });
  await assert.rejects(api.fetchTracks(target), /没有可用字幕/);
});

test('原生结果 CID 不匹配时使用接口和本地 WBI 材料兜底', async () => {
  const calls = [];
  const { api } = setup({
    window: { player: nativePlayer(nativeData({ cid: 999 })) },
    localStorage: { getItem: (key) => key === 'wbi_img_urls' ? wbiUrls : '0' },
    fetch: async (url) => { calls.push(url); return jsonResponse(nativeData()); },
  });
  assert.equal((await api.fetchTracks(target)).length, 1);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('/x/player/wbi/v2?'));
});

test('原生登录前缓存不会遮蔽当前登录用户的字幕', async () => {
  let calls = 0;
  const player = { ...nativePlayer(nativeData({ login_mid: 0 })), getUserInfo: () => ({ mid: 123 }) };
  const { api } = setup({ window: { player, UNIFY_HTTP_WBI_CONFIG: wbiUrls }, fetch: async () => { calls++; return jsonResponse(nativeData()); } });
  assert.equal((await api.fetchTracks(target)).length, 1);
  assert.equal(calls, 1);
});

test('原生读取期间切换视频会取消操作，不请求旧视频兜底', async () => {
  let current = target;
  const player = { getManifest: () => current, fetch: async () => { current = { ...target, cid: 202 }; return nativeData(); } };
  const { api } = setup({ window: { player }, fetch: () => assert.fail('不应请求旧视频') });
  await assert.rejects(api.fetchTracks(target), { name: 'AbortError' });
});

test('取消等待原生缓存后不兜底，不干扰原生 Promise 的完成', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const player = { ...nativePlayer(), fetch: () => pending };
  const { api } = setup({ window: { player }, fetch: () => assert.fail('不应发起兜底请求') });
  const controller = new AbortController();
  const loading = api.fetchTracks(target, controller.signal);
  controller.abort();
  await assert.rejects(loading, { name: 'AbortError' });
  finish(nativeData());
  assert.equal((await pending).code, 0);
});

test('原生缓存等待超时后仍可以通过接口导出', async () => {
  let calls = 0;
  const { api } = setup({
    window: { player: { ...nativePlayer(), fetch: () => new Promise(() => {}) }, UNIFY_HTTP_WBI_CONFIG: wbiUrls },
    setTimeout: (callback, delay) => setTimeout(callback, delay === 4000 ? 10 : delay),
    fetch: async () => { calls++; return jsonResponse(nativeData()); },
  });
  assert.equal((await api.fetchTracks(target)).length, 1);
  assert.equal(calls, 1);
});

test('页面配置缺失时直接使用 localStorage WBI，不请求 nav', async () => {
  const { api } = setup({ localStorage: { getItem: (key) => key === 'wbi_img_urls' ? wbiUrls : '0' }, fetch: () => assert.fail('不应请求 nav') });
  assert.equal((await api.getMixinKey()).length, 32);
});

test('本地 WBI 被拒绝后刷新一次 nav 并重试', async () => {
  const calls = [];
  const [img_url, sub_url] = wbiUrls.split('-');
  const { api } = setup({
    window: { UNIFY_HTTP_WBI_CONFIG: wbiUrls },
    fetch: async (url) => {
      calls.push(url);
      return jsonResponse(url.includes('/nav') ? { code: 0, data: { wbi_img: { img_url, sub_url } } } : calls.length === 1 ? { code: -403 } : nativeData());
    },
  });
  assert.equal((await api.fetchTracks(target)).length, 1);
  assert.equal(calls.length, 3);
  assert.ok(calls[1].endsWith('/nav'));
});

test('同一视频字幕在重复导出和切换格式时只读取一次正文', async () => {
  let calls = 0;
  const body = [{ from: 0, to: 1, content: '测试' }];
  const { api } = setup({ fetch: async () => { calls++; return jsonResponse({ body }); } });
  assert.ok(api.toSrt(await api.fetchBody(track, undefined, target)).includes('测试'));
  assert.equal(api.toText(await api.fetchBody(track, undefined, target)), '测试\n');
  assert.equal(calls, 1);
});

test('正文缓存按视频 CID 和字幕地址隔离', async () => {
  let calls = 0;
  const { api } = setup({ fetch: async () => { calls++; return jsonResponse({ body: [{ from: 0, to: 1, content: String(calls) }] }); } });
  await api.fetchBody(track, undefined, target);
  await api.fetchBody(track, undefined, { ...target, cid: 202 });
  await api.fetchBody({ ...track, subtitle_url: track.subtitle_url + '?version=2' }, undefined, target);
  assert.equal(calls, 3);
});

test('失败正文不缓存，下一次可重新读取', async () => {
  let calls = 0;
  const { api } = setup({ fetch: async () => jsonResponse({ body: ++calls === 1 ? [] : [{ from: 0, to: 1, content: '测试' }] }) });
  await assert.rejects(api.fetchBody(track, undefined, target), /字幕内容为空/);
  assert.equal((await api.fetchBody(track, undefined, target)).length, 1);
  assert.equal(calls, 2);
});

test('即使正文已缓存，取消操作也不能继续导出', async () => {
  const { api } = setup({ fetch: async () => jsonResponse({ body: [{ from: 0, to: 1, content: '测试' }] }) });
  await api.fetchBody(track, undefined, target);
  const controller = new AbortController();controller.abort();
  await assert.rejects(api.fetchBody(track, controller.signal, target), { name: 'AbortError' });
});

test('正文缓存仅保留最近八条', async () => {
  let calls = 0;
  const { api } = setup({ fetch: async () => { calls++; return jsonResponse({ body: [{ from: 0, to: 1, content: '测试' }] }); } });
  for (let i = 0; i < 9; i++) await api.fetchBody({ ...track, subtitle_url: track.subtitle_url + '?id=' + i }, undefined, target);
  await api.fetchBody({ ...track, subtitle_url: track.subtitle_url + '?id=8' }, undefined, target);
  assert.equal(calls, 9);
  await api.fetchBody({ ...track, subtitle_url: track.subtitle_url + '?id=0' }, undefined, target);
  assert.equal(calls, 10);
});

test('字幕 CDN 使用匿名请求，元数据接口继续携带登录态', async () => {
  const seen = [];
  const { api } = setup({ fetch: async (url, options) => { seen.push({ url, credentials: options.credentials }); return jsonResponse({ body: [{ from: 0, to: 1, content: '测试' }] }); } });
  await api.fetchBody(track, undefined, target);
  await api.apiGet('https://api.bilibili.com/x/player/wbi/v2');
  assert.equal(seen[0].credentials, 'omit');
  assert.equal(seen[1].credentials, 'include');
});

test('字幕 CDN 回退只将字幕 URL 交给扩展后台', async () => {
  const requests = [];
  const { api } = setup({
    fetch: async () => { throw new TypeError('CORS'); },
    request: async (type, payload) => {
      requests.push({ type, payload: structuredClone(payload) });
      return { body: [{ from: 0, to: 1, content: '测试' }] };
    },
  });
  assert.equal((await api.fetchBody(track, undefined, target)).length, 1);
  assert.deepEqual(requests, [{ type: 'subtitle.fetch', payload: { url: 'https://aisubtitle.hdslb.com/test' } }]);
});
