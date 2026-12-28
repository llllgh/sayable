import {defineConfig} from '@playwright/test';

export default defineConfig({
  testDir:'./scripts',testMatch:'design.pw.mjs',timeout:90000,workers:3,
  outputDir:'./test-results/design',reporter:'list',
  webServer:{command:'npm run dev -- --port 5173 --strictPort',url:'http://127.0.0.1:5173',reuseExistingServer:true},
  use:{baseURL:'http://127.0.0.1:5173',isMobile:true,hasTouch:true,deviceScaleFactor:1,
    locale:'zh-CN',timezoneId:'Asia/Hong_Kong',reducedMotion:'reduce',screenshot:'only-on-failure'},
  projects:[[320,640],[360,740],[390,844],[430,932],[768,1024]].map(([width,height])=>({name:`${width}`,use:{viewport:{width,height}}})),
  snapshotPathTemplate:'./tests/design-goldens/{platform}/{arg}{ext}',
  expect:{toHaveScreenshot:{animations:'disabled',caret:'hide',maxDiffPixelRatio:0.001}}
});
