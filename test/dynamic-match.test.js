import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLotteryResult } from '../src/dynamic/match.js';

test('匹配 B 站默认的抽奖结果动态文案', () => {
  assert.equal(isLotteryResult('恭喜@甲@乙@丙等10位同学中奖，已私信通知，详情请点击抽奖查看。'), true);
  assert.equal(isLotteryResult('恭喜@甲中奖，已私信通知，详情请点击抽奖查看'), true);
});

test('允许分段排版、不可见空白和中英文标点差异', () => {
  const text = '　恭喜\u200b ＠甲\r\n @乙\u00a0等 10 位同学中奖, 已私信通知，详情请点击互动抽奖查看!\uFEFF';
  assert.equal(isLotteryResult(text), true);
});

test('保留抽奖参与帖、普通转发、开奖预告和未读完的正文', () => {
  const posts = [
    '互动抽奖：关注并转发参与，中奖后将私信通知。',
    '明天公布抽奖结果，详情请点击互动抽奖查看。',
    '恭喜@甲中奖，已私信通知。',
    '恭喜@甲中奖，已私信通知，详情请点...',
    '恭喜所有中奖者中奖，已私信通知，详情请点击抽奖查看。',
    '看到一条动态说：恭喜@甲中奖，已私信通知，详情请点击抽奖查看。',
    '恭喜@甲中奖，已私信通知，详情请点击抽奖查看。下周还有活动。',
    '恭喜@甲，中奖名单明天公布。中奖，已私信通知，详情请点击抽奖查看。',
    '',
    null,
  ];
  for (const post of posts) assert.equal(isLotteryResult(post), false, String(post));
});
