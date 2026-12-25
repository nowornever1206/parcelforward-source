import { defineConfig, devices } from '@playwright/test'
import base from './playwright.config'

// Screen-recorded runs for review: web 16:9 and phone 9:16, one test at a time, a video of every page.
// npx playwright test -c playwright.video.config.ts <spec files>   → videos in test-results-video/
const VIDEO_DIR = 'test-results-video'
const web = { width: 1600, height: 900 }
const phone = { width: 405, height: 720 }
// Tests that open extra browsers spread `project.use` into newContext: recordVideo makes those record too.
const rec = (size: { width: number; height: number }) => ({ recordVideo: { dir: VIDEO_DIR, size } }) as object

export default defineConfig({
  ...base,
  workers: 1,
  outputDir: VIDEO_DIR,
  reporter: [['list']],
  projects: [
    {
      name: 'web-16x9',
      use: { ...devices['Desktop Chrome'], viewport: web, video: { mode: 'on', size: web }, ...rec(web) },
    },
    {
      name: 'mobile-9x16',
      use: { ...devices['Pixel 7'], viewport: phone, video: { mode: 'on', size: phone }, ...rec(phone) },
    },
  ],
})
