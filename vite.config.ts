import { defineConfig, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Emits sw.js with a precache list of the built files, so the app shell works offline. */
function serviceWorker(): Plugin {
  return {
    name: 'alo-sw',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = [
        './', './index.html', './manifest.webmanifest', './icons/icon.svg', './icons/icon-192.png',
        './icons/icon-512.png', './icons/maskable-512.png', './icons/apple-touch-icon.png',
        ...Object.keys(bundle).filter((f) => f !== 'index.html').map((f) => './' + f),
      ];
      const template = readFileSync('src/sw.template.js', 'utf8');
      const html = bundle['index.html'];
      const version = createHash('sha256')
        .update(files.join() + template + (html && 'source' in html ? String(html.source) : ''))
        .digest('hex')
        .slice(0, 10);
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: template.replace('__VERSION__', version).replace('__FILES__', JSON.stringify([...new Set(files)])),
      });
    },
  };
}

export default defineConfig({
  // Relative paths work for any repository name and for custom domains.
  base: './',
  plugins: [react(), serviceWorker()],
});
