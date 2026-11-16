import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(root, '../../..');
const PORT = Number(process.env.UAT_PORT || 8790);
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: root,
  testMatch: ['setup/*.setup.ts', 'specs/*.spec.ts'],
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: path.join(root, 'artifacts/test-output'),
  reporter: [
    ['list'],
    ['json', { outputFile: path.join(root, 'artifacts/results.json') }],
    ['html', { outputFolder: path.join(root, 'artifacts/html'), open: 'never' }],
  ],
  use: {
    baseURL: BASE_URL,
    channel: 'chrome',
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1512, height: 900 },
    trace: 'off',
    screenshot: 'only-on-failure',
    timeout: 150_000,
  },
  projects: [
    { name: 'setup', testMatch: /setup\/seed\.setup\.ts/ },
    {
      name: 'uat',
      testMatch: /specs\/.*\.spec\.ts/,
      dependencies: ['setup'],
    },
  ],
  webServer: {
    command: 'node setup/start-server.mjs',
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    cwd: root,
  },
  metadata: { repo },
});
