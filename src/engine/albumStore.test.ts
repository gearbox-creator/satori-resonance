import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeStitchedDurationSec } from './albumStore';
import {
  PREBUILT_SESSIONS,
  encodeAudioPathSegments,
  getPrebuiltTrackUrls,
  isPrebuiltSessionReady,
  type PrebuiltSessionItem,
} from './audioEngine';

describe('Saved Albums & R2 Multi-Track Suite helpers', () => {
  it('computes equal-power stitched duration with 40% safety clamp', () => {
    // 3 tracks of 600s with 12s crossfade: 600 + (600-12) + (600-12) = 1776s
    expect(computeStitchedDurationSec([600, 600, 600], 12)).toBe(1776);
    // Short 10s adjacent clip clamps 12s crossfade to 40% = 4s
    expect(computeStitchedDurationSec([100, 10], 12)).toBe(106);
    expect(computeStitchedDurationSec([], 12)).toBe(0);
    expect(computeStitchedDurationSec([300], 12)).toBe(300);
  });

  it('percent-encodes audio path segments cleanly while preserving slashes', () => {
    expect(encodeAudioPathSegments('Obsidian Drift', '03-Obsidian Drift.mp3')).toBe(
      'Obsidian%20Drift/03-Obsidian%20Drift.mp3'
    );
    expect(encodeAudioPathSegments('Crystaline-Awekening', '03-Crystalline Awakening.mp3')).toBe(
      'Crystaline-Awekening/03-Crystalline%20Awakening.mp3'
    );
  });

  it('loads all 8 curated 6-movement suites (48 tracks) matching exact Audio-Masters files', () => {
    expect(PREBUILT_SESSIONS).toHaveLength(8);
    const mastersRoot = path.resolve(process.cwd(), '..', 'Audio-Masters');
    let totalTracks = 0;

    for (const suite of PREBUILT_SESSIONS) {
      expect(isPrebuiltSessionReady(suite)).toBe(true);
      expect(suite.tracks).toHaveLength(6);
      const urls = getPrebuiltTrackUrls(suite);
      expect(urls).toHaveLength(6);

      for (const url of urls) {
        // Must have zero raw unencoded spaces
        expect(url).not.toMatch(/\s/);
        expect(url.endsWith('.mp3')).toBe(true);

        // Verify decoded <folder>/<filename> exists inside ../Audio-Masters/
        const segments = url.split('/');
        const fileName = decodeURIComponent(segments[segments.length - 1]);
        const folderName = decodeURIComponent(segments[segments.length - 2]);
        const fullPath = path.join(mastersRoot, folderName, fileName);
        expect(fs.existsSync(fullPath)).toBe(true);
      }
      totalTracks += urls.length;
    }
    expect(totalTracks).toBe(48);
  });

  it('resolves single-url and multi-track R2 album suites cleanly', () => {
    const placeholderSuite: PrebuiltSessionItem = {
      id: 'p1',
      title: 'Placeholder Suite',
      artist: 'Satori',
      sourceType: 'r2',
      url: '',
      crossfadeSec: 12,
      tracks: [
        { title: 'I', url: '' },
        { title: 'II', url: '' },
      ],
      mood: 'Calm',
      musicalKey: 'C',
      durationSec: 1200,
      tags: [],
    };
    expect(getPrebuiltTrackUrls(placeholderSuite)).toEqual([]);
    expect(isPrebuiltSessionReady(placeholderSuite)).toBe(false);

    const readySuite: PrebuiltSessionItem = {
      ...placeholderSuite,
      tracks: [
        { title: 'I', url: 'https://cdn.example.r2.dev/m1.mp3' },
        { title: 'II', url: 'https://cdn.example.r2.dev/m2.mp3' },
      ],
    };
    expect(getPrebuiltTrackUrls(readySuite)).toEqual([
      'https://cdn.example.r2.dev/m1.mp3',
      'https://cdn.example.r2.dev/m2.mp3',
    ]);
    expect(isPrebuiltSessionReady(readySuite)).toBe(true);

    const singleTrack: PrebuiltSessionItem = {
      ...placeholderSuite,
      tracks: undefined,
      url: 'https://cdn.example.r2.dev/single.mp3',
    };
    expect(getPrebuiltTrackUrls(singleTrack)).toEqual(['https://cdn.example.r2.dev/single.mp3']);
    expect(isPrebuiltSessionReady(singleTrack)).toBe(true);
  });
});
