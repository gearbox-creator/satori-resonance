import { useEffect } from 'react';

interface UseMediaSessionOptions {
  title: string;
  carrierHz: number;
  audioLabel: string;
  isPlaying: boolean;
  elapsedSec: number;
  durationSec: number;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
}

/**
 * Syncs Media Session API metadata, playbackState, positionState, and
 * play/pause/stop action handlers for Android/iOS lock screens and Bluetooth earbuds.
 */
export function useMediaSession({
  title,
  carrierHz,
  audioLabel,
  isPlaying,
  elapsedSec,
  durationSec,
  onPlay,
  onPause,
  onStop,
}: UseMediaSessionOptions): void {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;

    if (typeof MediaMetadata !== 'undefined') {
      try {
        ms.metadata = new MediaMetadata({
          title: title || 'Resonant Session',
          artist: 'Satori Resonance',
          album: `${carrierHz} Hz · ${audioLabel}`,
          artwork: [
            { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          ],
        });
      } catch {
        // ignore unsupported metadata fields
      }
    }
  }, [title, carrierHz, audioLabel]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    ms.playbackState = isPlaying ? 'playing' : elapsedSec > 0 ? 'paused' : 'none';

    if (typeof ms.setPositionState === 'function' && durationSec > 0) {
      try {
        ms.setPositionState({
          duration: durationSec,
          playbackRate: 1.0,
          position: Math.max(0, Math.min(durationSec, elapsedSec)),
        });
      } catch {
        // ignore if browser rejects position updates while idle
      }
    }
  }, [isPlaying, elapsedSec, durationSec]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;

    const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // ignore unsupported actions
      }
    };

    setHandler('play', () => onPlay());
    setHandler('pause', () => onPause());
    setHandler('stop', () => onStop());

    return () => {
      setHandler('play', null);
      setHandler('pause', null);
      setHandler('stop', null);
    };
  }, [onPlay, onPause, onStop]);
}
