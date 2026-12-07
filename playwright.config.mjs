import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test',
  timeout: 30000,
  reporter: [['list']],
  use: {
    browserName: 'chromium',
    headless: true,
    viewport: { width: 1920, height: 1080 },
    // the loader is a file:// page that frames http dashboards, as on the TV
    launchOptions: { args: ['--allow-file-access-from-files'] },
  },
});
