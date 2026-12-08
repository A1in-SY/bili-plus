export const DEFAULT_SETTINGS = Object.freeze({
  subtitleEnabled: true,
  imEnabled: true,
  shareEnabled: true,
  lotteryResultEnabled: true,
});

export async function readSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return Object.fromEntries(
    Object.entries(DEFAULT_SETTINGS).map(([name, defaultValue]) => [
      name,
      typeof settings?.[name] === 'boolean' ? settings[name] : defaultValue,
    ]),
  );
}
