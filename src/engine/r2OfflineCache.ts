/**
 * Browser Cache Storage helper for Cloudflare R2 Prebuilt Sessions & Multi-Track Albums.
 * Shares the 'r2-audio-tracks' cache namespace configured in Workbox runtimeCaching.
 */

const R2_AUDIO_CACHE_NAME = 'r2-audio-tracks';

export function isOfflineCacheSupported(): boolean {
  return typeof window !== 'undefined' && 'caches' in window;
}

export async function isAlbumCachedOffline(urls: string[]): Promise<boolean> {
  if (!isOfflineCacheSupported() || urls.length === 0) return false;
  try {
    const cache = await caches.open(R2_AUDIO_CACHE_NAME);
    for (const url of urls) {
      const match = await cache.match(url);
      if (!match) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function saveAlbumOffline(
  urls: string[],
  onProgress?: (completed: number, total: number) => void
): Promise<void> {
  if (!isOfflineCacheSupported()) {
    throw new Error('Offline Cache Storage is unavailable in this browser');
  }
  const cache = await caches.open(R2_AUDIO_CACHE_NAME);
  let completed = 0;
  for (const url of urls) {
    const res = await fetch(url, { mode: 'cors' });
    if (!res.ok) {
      throw new Error(`Failed to download track (${res.status})`);
    }
    await cache.put(url, res.clone());
    completed++;
    onProgress?.(completed, urls.length);
  }
}

export async function removeAlbumOffline(urls: string[]): Promise<void> {
  if (!isOfflineCacheSupported()) return;
  const cache = await caches.open(R2_AUDIO_CACHE_NAME);
  for (const url of urls) {
    await cache.delete(url);
  }
}
