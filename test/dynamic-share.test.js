import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildShareParams,
  cleanShareContent,
  formatShareLinkLabel,
  isChargingBlockText,
  normalizeShareImage,
  parseShareResult,
} from '../src/dynamic/share-content.js';

test('识别充电专属付费墙文案', () => {
  assert.equal(isChargingBlockText('高档充电专属动态\n加入当前UP主的30元档包月充电即可解锁观看'), true);
  assert.equal(isChargingBlockText('充电专属内容'), true);
  assert.equal(isChargingBlockText('该动态已被删除'), false);
  assert.equal(isChargingBlockText(''), false);
  assert.equal(isChargingBlockText(null), false);
});

test('清理分享文案中的作者前缀和末尾短链', () => {
  const raw = '来自PureCosmos哔哩哔哩动态：  这里实验下哈~ 内容内容 https://b23.tv/GLwcCAA ';
  assert.deepEqual(cleanShareContent(raw), {
    text: '这里实验下哈~ 内容内容',
    link: 'https://b23.tv/GLwcCAA',
  });
  assert.deepEqual(cleanShareContent('来自某UP哔哩哔哩动态： 实际内容 https://bili2233.cn/t9GGjpY'), {
    text: '实际内容',
    link: 'https://bili2233.cn/t9GGjpY',
  });
  assert.deepEqual(cleanShareContent('正文[UPOWER_3546896196962705_记录喵]结尾 https://b23.tv/AbC123'), {
    text: '正文[记录喵]结尾',
    link: 'https://b23.tv/AbC123',
  });
  assert.deepEqual(cleanShareContent('普通正文\n第二行'), {
    text: '普通正文\n第二行',
    link: '',
  });
  assert.deepEqual(cleanShareContent(''), { text: '', link: '' });
});

test('从分享接口响应中解析正文与短链并校验链接格式', () => {
  assert.deepEqual(parseShareResult({
    content: '来自某UP哔哩哔哩动态： 实际内容 https://b23.tv/AbC123',
    link: 'https://b23.tv/AbC123',
  }), {
    content: '来自某UP哔哩哔哩动态： 实际内容 https://b23.tv/AbC123',
    link: 'https://b23.tv/AbC123',
    image: '',
  });
  assert.deepEqual(parseShareResult({ content: '只有正文', link: 'javascript:alert(1)' }), {
    content: '只有正文',
    link: '',
    image: '',
  });
  assert.deepEqual(parseShareResult({ content: '正文 https://bili2233.cn/t9GGjpY', link: 'https://bili2233.cn/t9GGjpY' }), {
    content: '正文 https://bili2233.cn/t9GGjpY',
    link: 'https://bili2233.cn/t9GGjpY',
    image: '',
  });
  assert.deepEqual(parseShareResult({
    content: '正文',
    picture: 'http://i0.hdslb.com/bfs/new_dyn/abc.png@160w_160h_1e_1c_!enable-zoom',
  }), {
    content: '正文',
    link: '',
    image: 'https://i0.hdslb.com/bfs/new_dyn/abc.png',
  });
  assert.equal(parseShareResult({ content: '   ' }), null);
  assert.equal(parseShareResult(null), null);
});

test('规范化分享封面图，保留内容图并丢弃头像和站外地址', () => {
  assert.equal(
    normalizeShareImage('http://i0.hdslb.com/bfs/new_dyn/abc.png@160w_160h_1e_1c_!enable-zoom'),
    'https://i0.hdslb.com/bfs/new_dyn/abc.png',
  );
  assert.equal(
    normalizeShareImage('https://album.biliimg.com/bfs/new_dyn/def.png@160w_160h'),
    'https://album.biliimg.com/bfs/new_dyn/def.png',
  );
  assert.equal(normalizeShareImage('https://i1.hdslb.com/bfs/face/avatar.jpg@160w_160h'), '');
  assert.equal(normalizeShareImage('https://evil.example.com/bfs/new_dyn/x.png'), '');
  assert.equal(normalizeShareImage('javascript:alert(1)'), '');
  assert.equal(normalizeShareImage(null), '');
});

test('构造分享接口参数包含动态 oid 与微博渠道', () => {
  const params = buildShareParams('1249226680156815381', 'fixture-buvid');
  assert.equal(params.get('oid'), '1249226680156815381');
  assert.equal(params.get('share_channel'), 'SINA');
  assert.equal(params.get('share_id'), 'dt.dt-detail.0.0.pv');
  assert.equal(params.get('share_origin'), 'dynamic');
  assert.equal(params.get('buvid'), 'fixture-buvid');
});

test('格式化分享短链为紧凑域名路径标签', () => {
  assert.equal(formatShareLinkLabel('https://b23.tv/AbC123'), 'b23.tv/AbC123');
  assert.equal(formatShareLinkLabel('https://bili2233.cn/t9GGjpY/'), 'bili2233.cn/t9GGjpY');
  assert.equal(formatShareLinkLabel('not-a-url'), '');
  assert.equal(formatShareLinkLabel(''), '');
});
