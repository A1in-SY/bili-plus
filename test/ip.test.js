import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildAppSignedQuery,
  deriveAppBuvid,
  extractCommentIp,
  extractCvFromPath,
  extractSpaceIp,
  extractSpaceUidFromPath,
  extractUidFromSpaceUrl,
  extractVideoIdFromLocation,
  formatIpLocation,
} from '../src/ip/format.js';
import { APP_SPACE_ENDPOINT, APP_VIEW_ENDPOINT, ARTICLE_VIEWINFO_ENDPOINT, createIpService } from '../src/ip/service.js';
import { resolveSettings } from '../src/shared/settings.js';

test('formatIpLocation 统一规范为与 App 一致的「IP属地：XX」格式', () => {
  assert.equal(formatIpLocation('IP属地：江苏'), 'IP属地：江苏');
  assert.equal(formatIpLocation('IP属地: 上海'), 'IP属地：上海');
  assert.equal(formatIpLocation('ip 属地：广东'), 'IP属地：广东');
  assert.equal(formatIpLocation('中国香港'), 'IP属地：中国香港');
  assert.equal(formatIpLocation('  浙江  '), 'IP属地：浙江');
  assert.equal(formatIpLocation('IP属地：'), '');
  assert.equal(formatIpLocation('   '), '');
  assert.equal(formatIpLocation(null), '');
});

test('extractCommentIp 与 extractSpaceIp 正确提取属地字段', () => {
  assert.equal(extractCommentIp({ reply_control: { location: 'IP属地：北京' } }), 'IP属地：北京');
  assert.equal(extractCommentIp({ reply_control: { location: '广东' } }), 'IP属地：广东');
  assert.equal(extractCommentIp({ reply_control: {} }), '');
  assert.equal(extractCommentIp(null), '');

  assert.equal(extractSpaceIp({
    card: {
      space_tag: [
        { type: 'school', title: '测试大学' },
        { type: 'location', title: 'IP属地：浙江' },
      ],
    },
  }), 'IP属地：浙江');

  assert.equal(extractSpaceIp({
    card: {
      space_tag: [],
      space_tag_bottom: [{ type: 'location', title: '日本' }],
    },
  }), 'IP属地：日本');

  assert.equal(extractSpaceIp({
    card: {
      space_tag: [{ type: 'other', title: 'IP属地：四川' }],
    },
  }), 'IP属地：四川');

  assert.equal(extractSpaceIp({ card: { space_tag: [] } }), '');
});

test('URL 与路径解析函数覆盖空间、名片链接、专栏和视频页', () => {
  assert.equal(extractSpaceUidFromPath('/946974'), '946974');
  assert.equal(extractSpaceUidFromPath('/946974/dynamic'), '946974');
  assert.equal(extractSpaceUidFromPath('/0/dynamic'), null);
  assert.equal(extractSpaceUidFromPath('/'), null);

  assert.equal(extractUidFromSpaceUrl('//space.bilibili.com/401742377/dynamic'), '401742377');
  assert.equal(extractUidFromSpaceUrl('https://space.bilibili.com/946974?spm_id_from=333'), '946974');
  assert.equal(extractUidFromSpaceUrl('https://www.bilibili.com/video/BV1xx'), null);

  assert.equal(extractCvFromPath('/read/cv54601776/'), '54601776');
  assert.equal(extractCvFromPath('/read/cv123'), '123');
  assert.equal(extractCvFromPath('/opus/123456'), null);

  assert.deepEqual(extractVideoIdFromLocation({ pathname: '/video/BV1QE1ZzLEP7/' }), { bvid: 'BV1QE1ZzLEP7' });
  assert.deepEqual(extractVideoIdFromLocation({ pathname: '/video/av170001' }), { aid: '170001' });
  assert.deepEqual(
    extractVideoIdFromLocation({ pathname: '/list/ml100', search: '?bvid=BV1QE1ZzLEP7' }),
    { bvid: 'BV1QE1ZzLEP7' },
  );
  assert.equal(extractVideoIdFromLocation({ pathname: '/opus/123' }), null);
});

test('buildAppSignedQuery 与 deriveAppBuvid 输出确定且格式正确', () => {
  const query = buildAppSignedQuery(
    { vmid: '946974', mobi_app: 'android' },
    { key: 'testkey', secret: 'testsec' },
    1700000000,
  );
  assert.match(query, /^appkey=testkey&mobi_app=android&ts=1700000000&vmid=946974&sign=[a-f0-9]{32}$/);

  const buvidA = deriveAppBuvid('device-1');
  const buvidB = deriveAppBuvid('device-1');
  assert.equal(buvidA, buvidB);
  assert.match(buvidA, /^XX[A-F0-9]{35}$/);
});

test('createIpService 缓存、并发去重、未绑定静默与风控冷却生效', async () => {
  let clock = 1000000;
  const calls = [];
  let nextSpaceResponse = () => Response.json({
    code: 0,
    data: { card: { space_tag: [{ type: 'location', title: 'IP属地：上海' }] } },
  });

  const service = createIpService({
    now: () => clock,
    ensureHeaders: async () => {},
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).startsWith(APP_SPACE_ENDPOINT)) return nextSpaceResponse();
      if (String(url).startsWith(APP_VIEW_ENDPOINT)) {
        return Response.json({ code: 0, data: { pub_location: '中国香港' } });
      }
      if (String(url).startsWith(ARTICLE_VIEWINFO_ENDPOINT)) {
        return Response.json({ code: 0, data: { location: '福建' } });
      }
      return new Response(null, { status: 404 });
    },
  });

  // 未绑定时直接静默返回，不发任何请求
  assert.deepEqual(await service.fetchSpaceIp('946974', null), { location: '', status: 'unbound' });
  assert.equal(calls.length, 0);

  // 并发去重 + 正常返回 + 缓存命中
  const binding = { accountId: '17', accessKey: 'ak-fixture', deviceId: 'dev-1' };
  const [r1, r2] = await Promise.all([
    service.fetchSpaceIp('946974', binding),
    service.fetchSpaceIp('946974', binding),
  ]);
  assert.deepEqual(r1, { location: 'IP属地：上海', status: 'ok' });
  assert.deepEqual(r2, { location: 'IP属地：上海', status: 'ok' });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /access_key=ak-fixture/);
  assert.equal(calls[0].options.credentials, 'omit');
  assert.match(calls[0].options.headers.buvid, /^XX[A-F0-9]{35}$/);

  assert.deepEqual(await service.fetchSpaceIp('946974', binding), { location: 'IP属地：上海', status: 'ok' });
  assert.equal(calls.length, 1);

  // 412 风控触发冷却，期间不再打接口
  nextSpaceResponse = () => new Response(null, { status: 412 });
  assert.deepEqual(await service.fetchSpaceIp('10086', binding), { location: '', status: 'rate_limited' });
  assert.equal(calls.length, 2);
  assert.deepEqual(await service.fetchSpaceIp('10087', binding), { location: '', status: 'rate_limited' });
  assert.equal(calls.length, 2);

  // 冷却过期后恢复请求
  clock += 61 * 1000;
  nextSpaceResponse = () => Response.json({ code: 0, data: { card: { space_tag: [] } } });
  assert.deepEqual(await service.fetchSpaceIp('10087', binding), { location: '', status: 'empty' });
  assert.equal(calls.length, 3);
  // 空结果同样命中缓存
  assert.deepEqual(await service.fetchSpaceIp('10087', binding), { location: '', status: 'empty' });
  assert.equal(calls.length, 3);

  // clearSpaceCache 清理缓存
  service.clearSpaceCache();
  assert.deepEqual(await service.fetchSpaceIp('10087', binding), { location: '', status: 'empty' });
  assert.equal(calls.length, 4);

  // 视频发布属地（无需 access_key）
  assert.deepEqual(await service.fetchVideoIp({ bvid: 'BV1QE1ZzLEP7' }), { location: 'IP属地：中国香港', status: 'ok' });
  assert.deepEqual(await service.fetchVideoIp({ bvid: 'BV1QE1ZzLEP7' }), { location: 'IP属地：中国香港', status: 'ok' });
  assert.equal(calls.filter((c) => c.url.startsWith(APP_VIEW_ENDPOINT)).length, 1);

  // 专栏发布属地（携带 Cookie）
  assert.deepEqual(await service.fetchArticleIp('54601776'), { location: 'IP属地：福建', status: 'ok' });
  const articleCall = calls.find((c) => c.url.startsWith(ARTICLE_VIEWINFO_ENDPOINT));
  assert.equal(articleCall.options.credentials, 'include');
});

test('resolveSettings 默认开启全部 IP 属地开关并保留用户覆盖', () => {
  const defaults = resolveSettings(undefined);
  assert.equal(defaults.ipEnabled, true);
  assert.equal(defaults.commentIpEnabled, true);
  assert.equal(defaults.spaceIpEnabled, true);
  assert.equal(defaults.hoverCardIpEnabled, true);
  assert.equal(defaults.contentIpEnabled, true);

  const custom = resolveSettings({ ipEnabled: false, commentIpEnabled: false, hoverCardIpEnabled: false });
  assert.equal(custom.ipEnabled, false);
  assert.equal(custom.commentIpEnabled, false);
  assert.equal(custom.spaceIpEnabled, true);
  assert.equal(custom.hoverCardIpEnabled, false);
  assert.equal(custom.contentIpEnabled, true);
});
