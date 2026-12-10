import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildCoverThumbUrl,
  fetchVideoCardInfo,
  formatDuration,
  normalizeCoverUrl,
  parsePastedVideoLinks,
  parseVideoUrl,
} from '../src/im/video-link.js';
import { DEFAULT_SETTINGS, resolveSettings } from '../src/shared/settings.js';

test('识别网页转发复制文案（含嵌套【】标题）与常见 B 站视频链接', () => {
  const sample = '【【明日方舟】“星星不愿入睡”DS-EX1~8摆完挂机全关卡攻略！操作轻松+语音详解的愉悦攻略！《明日方舟》|魔法Zc目录】 https://www.bilibili.com/video/BV128Ciz6EZZ/?share_source=copy_web&vd_source=56d538480c34ba66cc990f20fc9c19de';
  const parsed = parsePastedVideoLinks(sample);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].videoId, 'BV128Ciz6EZZ');
  assert.equal(parsed[0].canonicalUrl, 'https://www.bilibili.com/video/BV128Ciz6EZZ');
  assert.equal(
    parsed[0].fallbackTitle,
    '【明日方舟】“星星不愿入睡”DS-EX1~8摆完挂机全关卡攻略！操作轻松+语音详解的愉悦攻略！《明日方舟》|魔法Zc目录',
  );
  assert.equal(parsed[0].rawText, sample);
  assert.equal(parsed[0].hasTimestampOrPart, false);

  const bareCases = [
    ['https://www.bilibili.com/video/BV128Ciz6EZZ/', 'BV128Ciz6EZZ', false],
    ['https://www.bilibili.com/video/AV170001?p=2', 'av170001', true],
    ['https://m.bilibili.com/video/BV128Ciz6EZZ?t=45', 'BV128Ciz6EZZ', true],
    ['https://www.bilibili.com/s/video/BV128Ciz6EZZ?p=1&t=0', 'BV128Ciz6EZZ', false],
    ['https://www.bilibili.com/list/watchlater?bvid=BV128Ciz6EZZ&oid=1', 'BV128Ciz6EZZ', false],
    ['https://b23.tv/BV128Ciz6EZZ', 'BV128Ciz6EZZ', false],
    ['https://b23.tv/av170001', 'av170001', false],
  ];
  for (const [url, expectedId, expectedPart] of bareCases) {
    const result = parsePastedVideoLinks(url);
    assert.equal(result.length, 1, `should parse ${url}`);
    assert.equal(result[0].videoId, expectedId);
    assert.equal(result[0].hasTimestampOrPart, expectedPart);
  }

  // 支持多行纯视频分享与两行「【标题】\n链接」
  const multi = parsePastedVideoLinks([
    '【第一期】 https://www.bilibili.com/video/BV128Ciz6EZZ',
    'https://www.bilibili.com/video/av170001',
    '【两行格式】',
    'https://m.bilibili.com/video/BV1xx411c7mD',
  ].join('\n'));
  assert.deepEqual(
    multi.map((item) => [item.videoId, item.fallbackTitle]),
    [
      ['BV128Ciz6EZZ', '第一期'],
      ['av170001', ''],
      ['BV1xx411c7mD', '两行格式'],
    ],
  );
});

test('方案 A：混排正文、非视频链接与 App 短链不拦截', () => {
  const ignored = [
    '普通文本消息',
    '我觉得这个攻略很强 https://www.bilibili.com/video/BV128Ciz6EZZ',
    '【标题】 https://www.bilibili.com/video/BV128Ciz6EZZ 强烈推荐',
    '推荐你看：\nhttps://www.bilibili.com/video/BV128Ciz6EZZ',
    '【A】 https://www.bilibili.com/video/BV128Ciz6EZZ 【B】 https://www.bilibili.com/video/BV1xx411c7mD',
    'https://b23.tv/AbCd123',
    'https://b23.tv/BV12345',
    'https://www.bilibili.com/bangumi/play/ep123456',
    'https://live.bilibili.com/12345',
    'https://t.bilibili.com/1234567890',
    'https://www.bilibili.com/opus/1234567890',
    'https://example.com/video/BV128Ciz6EZZ',
  ];
  for (const input of ignored) {
    assert.deepEqual(parsePastedVideoLinks(input), [], `should ignore: ${input}`);
  }
  assert.equal(parseVideoUrl('https://b23.tv/AbCd123'), null);
  assert.equal(parseVideoUrl('https://www.bilibili.com/video/av0'), null);
});

test('封面 URL 规范化、缩略图后缀与时长格式化正确', () => {
  assert.equal(
    normalizeCoverUrl('http://i1.hdslb.com/bfs/archive/abc.jpg@320w_200h.webp'),
    'https://i1.hdslb.com/bfs/archive/abc.jpg',
  );
  assert.equal(
    normalizeCoverUrl('//i0.hdslb.com/bfs/archive/abc.png'),
    'https://i0.hdslb.com/bfs/archive/abc.png',
  );
  assert.equal(normalizeCoverUrl('javascript:alert(1)'), '');

  assert.equal(
    buildCoverThumbUrl('http://i1.hdslb.com/bfs/archive/abc.jpg'),
    'https://i1.hdslb.com/bfs/archive/abc.jpg@240w_150h_1c_1s.webp',
  );
  assert.equal(formatDuration(0), '');
  assert.equal(formatDuration(65), '01:05');
  assert.equal(formatDuration(722), '12:02');
  assert.equal(formatDuration(3661), '1:01:01');
});

test('fetchVideoCardInfo 解析 view 接口并正确处理异常响应', async () => {
  const calls = [];
  const info = await fetchVideoCardInfo('BV128Ciz6EZZ', {
    fallbackTitle: '兜底标题',
    fetchImpl: async (url, options) => {
      calls.push({ url, credentials: options.credentials });
      return Response.json({
        code: 0,
        data: {
          aid: 117755420410719,
          bvid: 'BV128Ciz6EZZ',
          title: '实测标题',
          pic: 'http://i1.hdslb.com/bfs/archive/test.jpg',
          owner: { name: '魔法Zc目录' },
          duration: 722,
        },
      });
    },
  });
  assert.deepEqual(calls, [{
    url: 'https://api.bilibili.com/x/web-interface/view?bvid=BV128Ciz6EZZ',
    credentials: 'include',
  }]);
  assert.deepEqual(info, {
    aid: 117755420410719,
    bvid: 'BV128Ciz6EZZ',
    title: '实测标题',
    author: '魔法Zc目录',
    cover: 'https://i1.hdslb.com/bfs/archive/test.jpg',
    thumbUrl: 'https://i1.hdslb.com/bfs/archive/test.jpg@240w_150h_1c_1s.webp',
    duration: 722,
    url: 'https://www.bilibili.com/video/BV128Ciz6EZZ',
  });

  await assert.rejects(
    () => fetchVideoCardInfo('av170001', {
      fetchImpl: async (url) => {
        assert.equal(url, 'https://api.bilibili.com/x/web-interface/view?aid=170001');
        return Response.json({ code: -404, message: '啥都木有' });
      },
    }),
    /啥都木有/,
  );

  await assert.rejects(
    () => fetchVideoCardInfo('BV128Ciz6EZZ', {
      fetchImpl: async () => { throw new TypeError('network down'); },
    }),
    /网络异常/,
  );
});

test('私信三项设置独立控制并兼容旧版 imEnabled 迁移', () => {
  assert.deepEqual(resolveSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(resolveSettings({ imEnabled: false }), {
    ...DEFAULT_SETTINGS,
    imQuoteEnabled: false,
    imImageEnabled: false,
    imVideoCardEnabled: false,
  });
  assert.deepEqual(resolveSettings({ imEnabled: false, imVideoCardEnabled: true }), {
    ...DEFAULT_SETTINGS,
    imQuoteEnabled: false,
    imImageEnabled: false,
    imVideoCardEnabled: true,
  });
  assert.deepEqual(resolveSettings({ imQuoteEnabled: true, imImageEnabled: false, imVideoCardEnabled: false }), {
    ...DEFAULT_SETTINGS,
    imQuoteEnabled: true,
    imImageEnabled: false,
    imVideoCardEnabled: false,
  });
});
