import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

export async function launchExtension(t) {
  const executablePath = process.env.BILI_PLUS_CHROME_PATH || chromium.executablePath();
  if (!existsSync(executablePath)) {
    if (process.env.BILI_PLUS_REQUIRE_BROWSER === '1') {
      throw new Error('Chromium is missing. Run npm run test:browser:install or set BILI_PLUS_CHROME_PATH.');
    }
    t.skip('Chromium is missing. Run npm run test:browser:install or set BILI_PLUS_CHROME_PATH.');
    return null;
  }
  const extensionPath = fileURLToPath(new URL('../dist', import.meta.url));
  const context = await chromium.launchPersistentContext('', {
    executablePath,
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
    acceptDownloads: true,
  });
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] ||
    await context.waitForEvent('serviceworker', { timeout: 10000 });
  return { context, worker, extensionId: new URL(worker.url()).host };
}
