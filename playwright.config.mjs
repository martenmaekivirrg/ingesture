import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  reporter: 'list',
  use: {
    ...devices['Pixel 7'],
    baseURL: 'http://127.0.0.1:8090',
    // page.route cannot see requests once a service worker controls the page,
    // so tests that mock GitHub block it; share tests opt back in.
    serviceWorkers: 'block',
    // The app moves nothing for someone who asked for less motion, so a test never waits for it.
    contextOptions: { reducedMotion: 'reduce' },
  },
  webServer: {
    command: 'node tests/e2e/server.mjs 8090',
    url: 'http://127.0.0.1:8090/index.html',
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
