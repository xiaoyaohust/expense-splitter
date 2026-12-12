import { defineConfig } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'expense-splitter-browser-'));
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  workers: 1,
  fullyParallel: false,
  use: {
    baseURL: 'http://127.0.0.1:3018',
    headless: true,
    channel:
      process.platform === 'darwin' && fs.existsSync('/Applications/Google Chrome.app')
        ? 'chrome'
        : undefined,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run start -- --hostname 127.0.0.1 --port 3018',
    url: 'http://127.0.0.1:3018',
    reuseExistingServer: false,
    env: { EXPENSE_DB_PATH: path.join(dir, 'ui.db') },
    timeout: 60000,
  },
});
