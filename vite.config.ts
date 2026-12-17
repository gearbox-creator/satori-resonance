import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const LOCAL_AUDIO_ALLOWED_FOLDERS = [
  'Celestial-Temple',
  'Celestial-Voices',
  'Crystaline-Awekening',
  'Midnight-Stillness',
  'Monastery-Overtones',
  'Obsidian Drift',
  'Sacred-Handpan',
  'Solar-Horizon',
] as const;

const LOCAL_AUDIO_SLUG_TO_FOLDER: Record<string, string> = {
  'celestial-temple': 'Celestial-Temple',
  'celestial-voices': 'Celestial-Voices',
  'crystalline-awakening': 'Crystaline-Awekening',
  'midnight-stillness': 'Midnight-Stillness',
  'monastery-overtones': 'Monastery-Overtones',
  'obsidian-drift': 'Obsidian Drift',
  'sacred-handpan': 'Sacred-Handpan',
  'solar-horizon': 'Solar-Horizon',
};

function resolveAllowedAudioFolder(requestedFolder: string): string | null {
  const exact = LOCAL_AUDIO_ALLOWED_FOLDERS.find(
    (f) => f === requestedFolder || f.toLowerCase() === requestedFolder.toLowerCase()
  );
  if (exact) return exact;
  return LOCAL_AUDIO_SLUG_TO_FOLDER[requestedFolder.toLowerCase()] ?? null;
}

function toCleanMp3Slug(filename: string): string {
  const base = filename.replace(/\.mp3$/i, '');
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${clean}.mp3`;
}

/**
 * Dev-server-only zero-copy bridge serving ../Audio-Masters/<folder>/<file>
 * at /local-audio/<folder>/<filename> with full HTTP Range (206) support.
 * Never included in production dist/ builds.
 */
function localAudioMastersBridgePlugin(): Plugin {
  const mastersRoot = path.resolve(__dirname, '..', 'Audio-Masters');

  return {
    name: 'local-audio-masters-bridge',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/local-audio', (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }
        const rawPath = (req.url || '').split('?')[0];
        const parts = rawPath
          .split('/')
          .filter(Boolean)
          .map((p) => {
            try {
              return decodeURIComponent(p);
            } catch {
              return p;
            }
          });
        if (parts.length !== 2) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }

        const [requestedFolder, requestedFile] = parts;
        const folderName = resolveAllowedAudioFolder(requestedFolder);
        if (!folderName) {
          res.statusCode = 404;
          res.end('Unknown suite folder');
          return;
        }

        const folderPath = path.join(mastersRoot, folderName);
        if (!fs.existsSync(folderPath)) {
          res.statusCode = 404;
          res.end('Audio-Masters folder not found');
          return;
        }

        const requestedClean = requestedFile.toLowerCase();
        const entries = fs.readdirSync(folderPath);
        const match = entries.find(
          (entry) =>
            entry.toLowerCase().endsWith('.mp3') &&
            (entry.toLowerCase() === requestedClean || toCleanMp3Slug(entry) === requestedClean)
        );

        if (!match) {
          res.statusCode = 404;
          res.end('Track not found');
          return;
        }

        const filePath = path.join(folderPath, match);
        const stat = fs.statSync(filePath);
        const totalSize = stat.size;
        const rangeHeader = req.headers.range;

        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Access-Control-Allow-Origin', '*');

        if (rangeHeader) {
          const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
          if (!m) {
            res.statusCode = 416;
            res.setHeader('Content-Range', `bytes */${totalSize}`);
            res.end();
            return;
          }
          const start = m[1] ? Number.parseInt(m[1], 10) : 0;
          const end = m[2] ? Math.min(totalSize - 1, Number.parseInt(m[2], 10)) : totalSize - 1;
          if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
            res.statusCode = 416;
            res.setHeader('Content-Range', `bytes */${totalSize}`);
            res.end();
            return;
          }
          res.statusCode = 206;
          res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
          res.setHeader('Content-Length', String(end - start + 1));
          if (req.method === 'HEAD') {
            res.end();
            return;
          }
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }

        res.statusCode = 200;
        res.setHeader('Content-Length', String(totalSize));
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(filePath).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [
    localAudioMastersBridgePlugin(),
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'favicon.ico',
        'favicon-16x16.png',
        'favicon-32x32.png',
        'apple-touch-icon.png',
        'icon-192.png',
        'icon-512.png',
        'icon-192-maskable.png',
        'icon-512-maskable.png',
      ],
      manifest: {
        id: '/',
        name: 'Satori Resonance',
        short_name: 'Satori Resonance',
        description: 'Resonant Frequency Audio · Holographic Visual Studio',
        theme_color: '#07090f',
        background_color: '#07090f',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icon-192-maskable.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: '/icon-512-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        skipWaiting: true,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,json}'],
        globIgnores: ['**/icon-source.png'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [
          /^\/assets\//,
          /^\/sw\.js$/,
          /^\/workbox-.*\.js$/,
          /^\/manifest\.webmanifest$/,
          /^\/local-audio\//,
          /\.(?:png|jpg|jpeg|svg|webp|ico|mp3|wav|ogg|m4a|json|js|css|woff2?)$/i,
        ],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/(?:audio\.satorikairos\.com|.*\.r2\.dev)\/.*\.(?:json)$/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'r2-manifests',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 7 },
            },
          },
          {
            urlPattern: /^https:\/\/(?:audio\.satorikairos\.com|.*\.r2\.dev)\/.*\.(?:mp3|wav|ogg|m4a)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'r2-audio-tracks',
              rangeRequests: true,
              expiration: { maxEntries: 64, maxAgeSeconds: 60 * 60 * 24 * 30 },
            },
          },
        ],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
            return 'react-vendor';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'icons-vendor';
          }
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
