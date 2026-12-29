export const DEFAULT_SETTINGS = Object.freeze({
  subtitleEnabled: true,
  imQuoteEnabled: true,
  imImageEnabled: true,
  imVideoCardEnabled: true,
  shareEnabled: true,
  lotteryResultEnabled: true,
  chargingContentEnabled: true,
  ipEnabled: true,
  commentIpEnabled: true,
  spaceIpEnabled: true,
  hoverCardIpEnabled: true,
  contentIpEnabled: true,
});

const LEGACY_IM_KEYS = new Set(['imQuoteEnabled', 'imImageEnabled', 'imVideoCardEnabled']);

export function resolveSettings(stored) {
  const legacyIm = typeof stored?.imEnabled === 'boolean' ? stored.imEnabled : undefined;
  return Object.fromEntries(
    Object.entries(DEFAULT_SETTINGS).map(([name, defaultValue]) => {
      if (typeof stored?.[name] === 'boolean') return [name, stored[name]];
      if (LEGACY_IM_KEYS.has(name) && legacyIm !== undefined) return [name, legacyIm];
      return [name, defaultValue];
    }),
  );
}

export async function readSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return resolveSettings(settings);
}
