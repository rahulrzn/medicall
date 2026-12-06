import { useCallback, useEffect, useRef, useState } from 'react';

const englishIndia = 'en-IN';
type RecognitionResult = ArrayLike<{ transcript: string }> & { isFinal: boolean };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onaudiostart: (() => void) | null;
  onaudioend: (() => void) | null;
  onresult: ((event: { resultIndex: number; results: ArrayLike<RecognitionResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};
type Browser = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};
type ActiveCapture = 'requesting' | 'listening' | 'processing';
type CaptureFailure = 'permission-denied' | 'unavailable' | 'error';
type CaptureState = { phase: 'idle' | ActiveCapture | CaptureFailure; status: string };
type Capture = { recognition: Recognition; timer?: ReturnType<typeof setTimeout> };
type Playback = { utterance: SpeechSynthesisUtterance; timer?: ReturnType<typeof setTimeout> };
type PlaybackState = { phase: 'idle' | 'starting' | 'responding' | 'error'; status: string };

const captureSteps = {
  requesting: { status: 'Waiting for the browser to allow microphone access and start audio.', timeout: 30_000, failure: 'Timed out waiting for the microphone. Check the browser’s permission prompt or use text.' },
  listening: { status: 'Listening for one message. Use Stop audio to interrupt.', timeout: 15_000, failure: 'Microphone capture timed out. Try a shorter message or use text.' },
  processing: { status: 'Audio capture ended. Waiting for the browser to transcribe it.', timeout: 10_000, failure: 'Timed out processing speech. Try again or use text.' },
} as const;
const playbackError = 'The browser couldn’t read that reply aloud. The reply is available in text.';

function recognitionConstructor() {
  const browser = window as Browser;
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

function recognitionError(code: string): CaptureState {
  switch (code) {
    case 'NotAllowedError':
    case 'SecurityError':
    case 'not-allowed':
      return { phase: 'permission-denied', status: 'Microphone access is blocked. Allow microphone access in this site’s permissions and check your system privacy settings, then retry here or use text.' };
    case 'service-not-allowed':
      return { phase: 'error', status: 'The browser blocked its speech recognition service. Check browser or managed-device settings, or use text.' };
    case 'NotFoundError':
    case 'NotReadableError':
    case 'audio-capture':
      return { phase: 'unavailable', status: 'No usable microphone. Connect or select an input device and close other apps using it, then retry or use text.' };
    case 'no-speech':
      return { phase: 'error', status: 'No speech was captured. Try the mic again or type your message.' };
    case 'language-not-supported':
      return { phase: 'error', status: 'The browser doesn’t support English (India) recognition. Use text instead.' };
    case 'network':
      return { phase: 'error', status: 'The browser’s speech service couldn’t connect. You can still use text.' };
    default:
      return { phase: 'error', status: 'Speech recognition stopped. Try again or type your message.' };
  }
}

export function useBrowserSpeech() {
  const capture = useRef<Capture | null>(null);
  const playback = useRef<Playback | null>(null);
  const [captureState, setCaptureState] = useState<CaptureState>({ phase: 'idle', status: '' });
  const [playbackState, setPlaybackState] = useState<PlaybackState>({ phase: 'idle', status: '' });
  const canListen = window.isSecureContext && typeof recognitionConstructor() === 'function';
  const canSpeak = typeof window.speechSynthesis?.speak === 'function' && typeof SpeechSynthesisUtterance === 'function';

  const releaseCapture = useCallback(() => {
    const previous = capture.current;
    capture.current = null;
    if (!previous) return;
    clearTimeout(previous.timer);
    const { recognition } = previous;
    recognition.onaudiostart = recognition.onaudioend = recognition.onresult = recognition.onerror = recognition.onend = null;
    try { recognition.abort(); } catch { return; }
  }, []);

  const releasePlayback = useCallback(() => {
    const previous = playback.current;
    playback.current = null;
    if (!previous) return;
    clearTimeout(previous.timer);
    previous.utterance.onstart = previous.utterance.onend = previous.utterance.onerror = null;
    try { window.speechSynthesis.cancel(); } catch { return; }
  }, []);

  const stopSpeaking = useCallback(() => {
    releasePlayback();
    setPlaybackState({ phase: 'idle', status: '' });
  }, [releasePlayback]);

  const stop = useCallback(() => {
    releaseCapture();
    stopSpeaking();
    setCaptureState({ phase: 'idle', status: '' });
  }, [releaseCapture, stopSpeaking]);

  useEffect(() => {
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      releaseCapture();
      releasePlayback();
    };
  }, [releaseCapture, releasePlayback, stop]);

  function listen(onDraft: (text: string) => void) {
    const Recognition = recognitionConstructor();
    if (!canListen || !Recognition || capture.current) return;
    stopSpeaking();
    try {
      const recognition = new Recognition();
      recognition.lang = englishIndia;
      recognition.continuous = false;
      recognition.interimResults = false;
      const attempt: Capture = { recognition };
      let phase: ActiveCapture = 'requesting';
      const finish = (state: CaptureState) => {
        if (capture.current !== attempt) return false;
        releaseCapture();
        setCaptureState(state);
        return true;
      };
      const transition = (next: ActiveCapture) => {
        if (capture.current !== attempt) return;
        clearTimeout(attempt.timer);
        phase = next;
        const { status, timeout, failure } = captureSteps[next];
        setCaptureState({ phase: next, status });
        attempt.timer = setTimeout(() => finish({ phase: 'error', status: failure }), timeout);
      };
      recognition.onaudiostart = () => { if (phase === 'requesting') transition('listening'); };
      recognition.onaudioend = () => { if (phase !== 'processing') transition('processing'); };
      recognition.onresult = ({ results, resultIndex }) => {
        const text = Array.from(results).slice(resultIndex ?? 0)
          .filter((result) => result.isFinal).map((result) => result[0]?.transcript.trim()).filter(Boolean).join(' ');
        if (text && finish({ phase: 'idle', status: 'Speech added to your message. Review it, then press Send.' })) onDraft(text);
      };
      recognition.onerror = ({ error }) => { finish(recognitionError(error)); };
      recognition.onend = () => {
        finish(phase === 'requesting' ? { phase: 'error', status: 'The browser ended recognition before reporting microphone audio. Check the input or use text.' } : recognitionError('no-speech'));
      };
      capture.current = attempt;
      transition('requesting');
      recognition.start();
    } catch (error) {
      releaseCapture();
      setCaptureState(recognitionError(error instanceof Error ? error.name : ''));
    }
  }

  const speak = useCallback((text: string) => {
    if (!canSpeak || capture.current) return;
    stopSpeaking();
    try {
      const synthesis = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(text);
      const voices = synthesis.getVoices();
      const voice = voices.find(({ lang }) => lang.toLowerCase() === 'en-in') ??
        voices.find(({ lang }) => /^en(?:[-_]|$)/i.test(lang));
      utterance.lang = voice?.lang ?? englishIndia;
      if (voice) utterance.voice = voice;
      const attempt: Playback = { utterance };
      const finish = (failed = false, cancel = false) => {
        if (playback.current !== attempt) return;
        if (cancel) releasePlayback();
        else {
          clearTimeout(attempt.timer);
          playback.current = null;
        }
        setPlaybackState(failed ? { phase: 'error', status: playbackError } : { phase: 'idle', status: '' });
      };
      utterance.onstart = () => {
        if (playback.current !== attempt) return;
        clearTimeout(attempt.timer);
        attempt.timer = setTimeout(() => finish(true, true), 90_000);
        setPlaybackState({ phase: 'responding', status: 'Reading the receptionist’s reply.' });
      };
      utterance.onend = () => finish();
      utterance.onerror = () => finish(true);
      playback.current = attempt;
      setPlaybackState({ phase: 'starting', status: 'Waiting for reply audio to start.' });
      attempt.timer = setTimeout(() => finish(true, true), 8_000);
      synthesis.speak(utterance);
    } catch {
      releasePlayback();
      setPlaybackState({ phase: 'error', status: playbackError });
    }
  }, [canSpeak, releasePlayback, stopSpeaking]);

  const capturing = captureState.phase === 'requesting' || captureState.phase === 'listening' || captureState.phase === 'processing';
  const playing = playbackState.phase === 'starting' || playbackState.phase === 'responding';
  const unavailable = !window.isSecureContext ? 'Open medicall over HTTPS or localhost to use the microphone. Text fallback still works.'
    : !canListen ? 'This browser doesn’t support microphone recognition. Use the text fallback or guide.' : '';
  const status = playbackState.status || captureState.status || unavailable || (!canSpeak
    ? 'Reply audio is unavailable; all replies are shown in text.' : 'Press the microphone once per message, or type below.');

  return { canListen, canSpeak, capturing, playing, capturePhase: captureState.phase, playbackStatus: playbackState.status,
    status, listen, speak, stop, stopSpeaking };
}
