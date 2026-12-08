export const CHANNEL = 'bili-plus';

async function unwrap(response) {
  const result = await response;
  if (!result?.ok) throw new Error(result?.error || '扩展响应不可用，请刷新页面后重试。');
  return result.data;
}

export function request(type, payload) {
  return unwrap(chrome.runtime.sendMessage({ channel: CHANNEL, type, payload }));
}

export function sendToTab(tabId, type, payload) {
  return unwrap(chrome.tabs.sendMessage(tabId, { channel: CHANNEL, type, payload }, { frameId: 0 }));
}

export function getSettings() {
  return request('settings.get');
}
