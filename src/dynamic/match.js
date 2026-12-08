const spacing = /[\p{White_Space}\u200b-\u200d\u2060\ufeff]/gu;
const resultAnnouncement = /^恭喜[@＠][^@＠，,。！!？?；;：:]+(?:[@＠][^@＠，,。！!？?；;：:]+)*中奖[，,]已私信通知[，,]详情请点击(?:互动)?抽奖查看[。.!！]?$/u;

export function isLotteryResult(text) {
  return typeof text === 'string' && resultAnnouncement.test(text.replace(spacing, ''));
}
