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
  onPreviousTrack?: () => void;
  onNextTrack?: () => void;
  onEnsureAudioActive?: () => void;
}

export interface MediaSessionActionHandlers {
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  onPreviousTrack?: () => void;
  onNextTrack?: () => void;
}

/**
 * Pure helper that binds play/pause/stop/previoustrack/nexttrack handlers to a MediaSession-like
 * object and returns a cleanup callback (enables direct unit testing without DOM mounting).
 */
export function bindMediaSessionHandlers(
  ms: Pick<MediaSession, 'setActionHandler'>,
  handlers: MediaSessionActionHandlers
): () => void {
  const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
    try {
      ms.setActionHandler(action, handler);
    } catch {
      // ignore unsupported actions
    }
  };

  setHandler('play', () => handlers.onPlay());
  setHandler('pause', () => handlers.onPause());
  setHandler('stop', () => handlers.onStop());
  setHandler('previoustrack', handlers.onPreviousTrack ? () => handlers.onPreviousTrack!() : null);
  setHandler('nexttrack', handlers.onNextTrack ? () => handlers.onNextTrack!() : null);

  return () => {
    setHandler('play', null);
    setHandler('pause', null);
    setHandler('stop', null);
    setHandler('previoustrack', null);
    setHandler('nexttrack', null);
  };
}

/**
 * Syncs Media Session API metadata, playbackState, positionState, and
 * play/pause/stop/previoustrack/nexttrack action handlers for Android/iOS lock screens & earbuds.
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
  onPreviousTrack,
  onNextTrack,
  onEnsureAudioActive,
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
    return bindMediaSessionHandlers(navigator.mediaSession, {
      onPlay,
      onPause,
      onStop,
      onPreviousTrack,
      onNextTrack,
    });
  }, [onPlay, onPause, onStop, onPreviousTrack, onNextTrack]);

  // Keep Android Chrome / mobile background & lock-screen audio alive across visibility transitions
  useEffect(() => {
    if (!isPlaying || typeof document === 'undefined') return;
    const handleVisibilityChange = () => {
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        try {
          navigator.mediaSession.playbackState = 'playing';
        } catch {
          // ignore
        }
      }
      onEnsureAudioActive?.();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isPlaying, onEnsureAudioActive]);
}
