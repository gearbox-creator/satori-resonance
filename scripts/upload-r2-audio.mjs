#!/usr/bin/env node
/**
 * Dev-only Cloudflare R2 audio suite uploader for Satori Resonance.
 * Reads all 8 suites (48 MP3 tracks) from ../Audio-Masters/ (read-only) and uploads
 * them to Cloudflare R2 under resonance/<slug>/<clean-filename> via `npx wrangler r2 object put`.
 *
 * Usage:
 *   node scripts/upload-r2-audio.mjs --dry-run
 *   node scripts/upload-r2-audio.mjs --bucket <r2-bucket-name> --dry-run
 *   node scripts/upload-r2-audio.mjs --bucket <r2-bucket-name>
 *   node scripts/upload-r2-audio.mjs --bucket <r2-bucket-name> --suite celestial-temple
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const mastersRoot = path.resolve(projectRoot, '..', 'Audio-Masters');

const PUBLIC_CDN_BASE = 'https://audio.satorikairos.com/resonance';
const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const CONTENT_TYPE = 'audio/mpeg';

const SUITE_FOLDERS = [
  { slug: 'celestial-temple', folder: 'Celestial-Temple' },
  { slug: 'midnight-stillness', folder: 'Midnight-Stillness' },
  { slug: 'obsidian-drift', folder: 'Obsidian Drift' },
  { slug: 'solar-horizon', folder: 'Solar-Horizon' },
  { slug: 'crystalline-awakening', folder: 'Crystaline-Awekening' },
  { slug: 'monastery-overtones', folder: 'Monastery-Overtones' },
  { slug: 'celestial-voices', folder: 'Celestial-Voices' },
  { slug: 'sacred-handpan', folder: 'Sacred-Handpan' },
];

function toCleanMp3Slug(filename) {
  const base = filename.replace(/\.mp3$/i, '');
  const clean = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${clean}.mp3`;
}

function parseArgs(argv) {
  let dryRun = false;
  let bucket = process.env.R2_BUCKET || 'satori-audio';
  let suiteFilter = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--bucket' && argv[i + 1]) {
      bucket = argv[++i];
    } else if (arg.startsWith('--bucket=')) {
      bucket = arg.slice('--bucket='.length);
    } else if (arg === '--suite' && argv[i + 1]) {
      suiteFilter = argv[++i];
    } else if (arg.startsWith('--suite=')) {
      suiteFilter = arg.slice('--suite='.length);
    }
  }
  return { dryRun, bucket, suiteFilter };
}

function main() {
  const { dryRun, bucket, suiteFilter } = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(mastersRoot)) {
    console.error(`ERROR: Audio-Masters directory not found at: ${mastersRoot}`);
    process.exit(1);
  }

  const targets = suiteFilter
    ? SUITE_FOLDERS.filter((s) => s.slug === suiteFilter)
    : SUITE_FOLDERS;

  if (targets.length === 0) {
    console.error(`ERROR: Unknown --suite "${suiteFilter}". Valid slugs: ${SUITE_FOLDERS.map((s) => s.slug).join(', ')}`);
    process.exit(1);
  }

  const jobs = [];
  let totalBytes = 0;

  for (const suite of targets) {
    const folderPath = path.join(mastersRoot, suite.folder);
    if (!fs.existsSync(folderPath)) {
      console.error(`ERROR: Missing local folder: ${folderPath}`);
      process.exit(1);
    }
    const files = fs
      .readdirSync(folderPath)
      .filter((f) => f.toLowerCase().endsWith('.mp3'))
      .sort();

    for (const file of files) {
      const absPath = path.join(folderPath, file);
      const stat = fs.statSync(absPath);
      const cleanName = toCleanMp3Slug(file);
      const objectKey = `resonance/${suite.slug}/${cleanName}`;
      const publicUrl = `${PUBLIC_CDN_BASE}/${suite.slug}/${cleanName}`;
      totalBytes += stat.size;
      jobs.push({
        slug: suite.slug,
        absPath,
        sizeBytes: stat.size,
        objectKey,
        publicUrl,
      });
    }
  }

  const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
  console.log(
    `\nSatori Resonance R2 Uploader — ${jobs.length} tracks (${totalMb} MB) · bucket="${bucket}"${dryRun ? ' [DRY RUN]' : ''}\n`
  );

  let uploaded = 0;
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i];
    const idxLabel = `[${String(i + 1).padStart(2, '0')}/${jobs.length}]`;
    const mb = (job.sizeBytes / (1024 * 1024)).toFixed(2);

    if (dryRun) {
      console.log(`${idxLabel} ${mb} MB  ${job.objectKey}`);
      console.log(`       src: ${job.absPath}`);
      console.log(`       url: ${job.publicUrl}`);
      continue;
    }

    console.log(`${idxLabel} Uploading ${job.objectKey} (${mb} MB)…`);
    const isWin = process.platform === 'win32';
    const cmd = isWin ? 'npx.cmd' : 'npx';
    const args = [
      'wrangler',
      'r2',
      'object',
      'put',
      `${bucket}/${job.objectKey}`,
      '--file',
      job.absPath,
      '--remote',
      '--content-type',
      CONTENT_TYPE,
      '--cache-control',
      CACHE_CONTROL,
    ];

    const result = spawnSync(cmd, args, {
      stdio: 'inherit',
      cwd: projectRoot,
      shell: isWin,
    });

    if (result.status !== 0) {
      console.error(`\nFAILED uploading ${job.objectKey} (exit ${result.status ?? 'unknown'})`);
      process.exit(result.status || 1);
    }
    uploaded++;
  }

  if (dryRun) {
    console.log(`\nDry run complete: ${jobs.length} tracks verified (${totalMb} MB total).`);
    console.log(`Run without --dry-run (and pass --bucket <your-r2-bucket>) to upload to Cloudflare R2.\n`);
  } else {
    console.log(`\nUpload complete: ${uploaded}/${jobs.length} tracks published to ${bucket}/resonance/.\n`);
  }
}

main();
