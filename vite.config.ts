import { defineConfig } from 'vite';
import { weeklyReadingLocal } from './scripts/weekly-reading-local.js';
import { weeklyDevProfile } from './scripts/weekly-dev-profile.js';
import { readingSourceLocal } from './scripts/reading-source-local.js';

export default defineConfig(({ command }) => {
  return {
    plugins: command === 'serve' ? [readingSourceLocal(),weeklyReadingLocal(process.cwd(), weeklyDevProfile)] : [],
    publicDir: 'public',
    build: {
      outDir: 'www',
      emptyOutDir: true,
      target: 'es2020',
      sourcemap: false,
    },
    server: {
      host: '127.0.0.1',
      fs: {
        deny: [
          '.env', '.env.*', '*.{crt,pem,keystore,jks,p12,pfx}', '**/.git/**',
          '**/.locue-weekly/**', '**/docs/reviews/**', '**/docs/branding/**',
          '**/artifacts/**', '**/.screenshots/**', '**/screenshots/**', '**/test-results/**', '**/playwright-report/**',
        ],
      },
    },
  };
});
