import { useCallback, useEffect, useRef, useState } from 'react';

type Playback = {
  controller: AbortController;
  deadline?: ReturnType<typeof setTimeout>;
  audio?: HTMLAudioElement;
  url?: string;
  play?: () => void;
};
type State = { phase: 'idle' | 'preparing' | 'playing' | 'needsGesture' | 'busy' | 'failed'; status: string };

const idle: State = { phase: 'idle', status: '' };
const maxWavBytes = 44 + 30 * 48_000 * 2;
const unavailable = 'Local reply audio is unavailable. You can read the reply in the conversation.';

export function useLocalPlayback(consentId: string | undefined) {
  const available = Boolean(consentId) && typeof Audio === 'function' && typeof URL.createObjectURL === 'function';
  const current = useRef<Playback | null>(null);
  const [state, setState] = useState<State>(idle);

  const release = useCallback(() => {
    const playback = current.current;
    if (!playback) return;
    current.current = null;
    clearTimeout(playback.deadline);
    playback.controller.abort();
    if (playback.audio) {
      const { audio } = playback;
      audio.onplaying = audio.onwaiting = audio.onended = audio.onpause = audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    if (playback.url) URL.revokeObjectURL(playback.url);
  }, []);

  const stop = useCallback(() => {
    release();
    setState(idle);
  }, [release]);

  useEffect(() => {
    setState(idle);
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      release();
    };
  }, [consentId, release, stop]);

  const speak = useCallback((text: string, language?: 'en' | 'ta' | 'hi') => {
    if (!available || !consentId) return;
    release();
    if ([...text].length > 500) {
      setState({ phase: 'failed', status: 'This reply is too long to read aloud locally. The full reply is in the conversation.' });
      return;
    }
    const playback: Playback = { controller: new AbortController() };
    current.current = playback;
    setState({ phase: 'preparing', status: 'Preparing local reply audio…' });

    function settle(message = '', phase: 'busy' | 'failed' = 'failed') {
      if (current.current !== playback) return;
      release();
      setState(message ? { phase, status: message } : idle);
    }

    playback.deadline = setTimeout(() => settle('Local reply audio timed out. Try again or read the reply.'), 12_000);
    void (async () => {
      try {
        const path = language ? `/api/speech/local/playback?language=${language}` : '/api/speech/local/playback';
        const response = await fetch(path, {
          method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
          headers: { 'Content-Type': 'application/json', 'X-Medicall-Speech-Consent': consentId },
          body: JSON.stringify({ text }), signal: playback.controller.signal,
        });
        if (response.status === 409) {
          settle('The local speech preview changed. Reload the page to use local reply audio.');
          return;
        }
        if (response.status === 429) {
          settle('Local reply audio is busy. Try again or read the reply in the conversation.', 'busy');
          return;
        }
        if (!response.ok || response.headers.get('content-type') !== 'audio/wav' || Number(response.headers.get('content-length')) > maxWavBytes) {
          settle(unavailable);
          return;
        }
        const wav = await response.blob();
        if (current.current !== playback) return;
        if (wav.size <= 44 || wav.size > maxWavBytes) {
          settle(unavailable);
          return;
        }
        const audio = new Audio();
        playback.audio = audio;
        playback.url = URL.createObjectURL(wav);
        let started = false;
        audio.onplaying = () => {
          if (current.current !== playback) return;
          if (!started) {
            started = true;
            clearTimeout(playback.deadline);
            playback.deadline = setTimeout(() => settle('Local reply audio timed out. You can read the reply.'), 35_000);
          }
          setState({ phase: 'playing', status: 'Reading the receptionist’s reply locally.' });
        };
        audio.onwaiting = () => {
          if (current.current === playback && started) setState({ phase: 'preparing', status: 'Waiting for local reply audio…' });
        };
        audio.onended = () => settle();
        audio.onpause = () => { if (!audio.ended) settle('Local reply audio was interrupted. Try again or read the reply.'); };
        audio.onerror = () => settle(unavailable);
        audio.src = playback.url;
        function onPlayError(error: unknown) {
          if (current.current !== playback) return;
          if (error instanceof DOMException && error.name === 'NotAllowedError') {
            clearTimeout(playback.deadline);
            playback.deadline = setTimeout(() => settle('Local reply audio expired. Enable read-aloud again or read the reply.'), 45_000);
            setState({ phase: 'needsGesture', status: 'Local audio is ready. Select Play reply to listen.' });
            return;
          }
          settle(unavailable);
        }
        playback.play = () => {
          if (current.current !== playback) return;
          clearTimeout(playback.deadline);
          playback.deadline = setTimeout(() => settle('Local reply audio timed out. Try again or read the reply.'), 5_000);
          setState({ phase: 'preparing', status: 'Starting local reply audio…' });
          try { void audio.play().catch(onPlayError); } catch (error) { onPlayError(error); }
        };
        playback.play();
      } catch {
        settle(unavailable);
      }
    })();
  }, [available, consentId, release]);

  return {
    available, active: state.phase === 'preparing' || state.phase === 'playing' || state.phase === 'needsGesture',
    failed: state.phase === 'failed', busy: state.phase === 'busy', needsGesture: state.phase === 'needsGesture',
    status: state.status, speak, stop, play: () => current.current?.play?.(),
  };
}
