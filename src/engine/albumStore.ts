/**
 * On-device IndexedDB storage for multiple named Multi-Stitch Meditation Albums.
 * Stores the original compressed audio File/Blob objects (never bloated Float32 PCM),
 * track order, metadata, and equal-power crossfade duration.
 */

export interface SavedAlbumTrack {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  sampleRate: number;
  blob: Blob;
}

export interface SavedStitchAlbum {
  id: string;
  name: string;
  crossfadeSec: number;
  createdAt: number;
  updatedAt: number;
  totalDurationSec: number;
  totalBytes: number;
  trackCount: number;
  tracks: SavedAlbumTrack[];
}

export type SavedStitchAlbumMeta = Omit<SavedStitchAlbum, 'tracks'>;

const DB_NAME = 'satori_resonance_albums_v1';
const DB_VERSION = 1;
const STORE_NAME = 'stitched_albums';

export function computeStitchedDurationSec(durationsSec: number[], crossfadeSec: number): number {
  if (durationsSec.length === 0) return 0;
  if (durationsSec.length === 1) return Math.max(0, durationsSec[0]);
  let total = Math.max(0, durationsSec[0]);
  for (let i = 1; i < durationsSec.length; i++) {
    const prev = Math.max(0, durationsSec[i - 1]);
    const cur = Math.max(0, durationsSec[i]);
    const safeFade = Math.min(Math.max(0, crossfadeSec), Math.min(prev, cur) * 0.4);
    total += cur - safeFade;
  }
  return total;
}

function openAlbumDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open album database'));
  });
}

function toMeta(record: SavedStitchAlbum): SavedStitchAlbumMeta {
  return {
    id: record.id,
    name: record.name,
    crossfadeSec: record.crossfadeSec,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    totalDurationSec: record.totalDurationSec,
    totalBytes: record.totalBytes,
    trackCount: record.trackCount,
  };
}

export async function listSavedAlbums(): Promise<SavedStitchAlbumMeta[]> {
  try {
    const db = await openAlbumDb();
    return await new Promise<SavedStitchAlbumMeta[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const records = (req.result as SavedStitchAlbum[] | undefined) ?? [];
        const metas = records.map(toMeta).sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(metas);
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to list saved albums'));
      tx.oncomplete = () => db.close();
    });
  } catch {
    return [];
  }
}

export async function getSavedAlbum(id: string): Promise<SavedStitchAlbum | null> {
  const db = await openAlbumDb();
  return new Promise<SavedStitchAlbum | null>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(id);
    req.onsuccess = () => resolve((req.result as SavedStitchAlbum | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('Failed to read saved album'));
    tx.oncomplete = () => db.close();
  });
}

export async function saveStitchAlbum(input: {
  id?: string;
  name: string;
  crossfadeSec: number;
  tracks: SavedAlbumTrack[];
}): Promise<SavedStitchAlbumMeta> {
  if (input.tracks.length === 0) {
    throw new Error('Cannot save an empty stitch album');
  }
  const now = Date.now();
  const cleanName = input.name.trim().slice(0, 64) || `Meditation Stitch (${input.tracks.length} tracks)`;
  const totalBytes = input.tracks.reduce((sum, t) => sum + (t.sizeBytes || t.blob.size), 0);
  const totalDurationSec = computeStitchedDurationSec(
    input.tracks.map((t) => t.durationSec),
    input.crossfadeSec
  );

  const record: SavedStitchAlbum = {
    id: input.id ?? `album-${now}-${Math.random().toString(36).slice(2, 7)}`,
    name: cleanName,
    crossfadeSec: Math.max(4, Math.min(20, Math.round(input.crossfadeSec))),
    createdAt: now,
    updatedAt: now,
    totalDurationSec,
    totalBytes,
    trackCount: input.tracks.length,
    tracks: input.tracks,
  };

  const db = await openAlbumDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('Failed to save album'));
    tx.oncomplete = () => db.close();
  });

  return toMeta(record);
}

export async function deleteSavedAlbum(id: string): Promise<void> {
  const db = await openAlbumDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('Failed to delete saved album'));
    tx.oncomplete = () => db.close();
  });
}
