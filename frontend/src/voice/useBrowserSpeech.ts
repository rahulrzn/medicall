import { useCallback, useEffect, useRef, useState } from 'react';

const englishIndia = 'en-IN';
type RecognitionResult = ArrayLike<{ transcript: string }> & { isFinal?: boolean };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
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
type Capture = { recognition: Recognition; timer: ReturnType<typeof setTimeout> };

function recognitionConstructor() {
  if (typeof window === 'undefined') return;
  const browser = window as Browser;
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

function clearCapture(capture: Capture) {
  clearTimeout(capture.timer);
  const { recognition } = capture;
  recognition.onresult = recognition.onerror = recognition.onend = null;
  try { recognition.abort(); } catch { return; }
}

function recognitionError(code: string) {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access is blocked. Check browser permissions, or use text.';
    case 'audio-capture':
      return 'The browser couldn’t access a microphone. You can use text instead.';
    case 'no-speech':
      return 'No speech was captured. Try the mic again or type your message.';
    case 'language-not-supported':
      return 'The browser doesn’t support English (India) recognition. Use text instead.';
    case 'network':
      return 'The browser’s speech service couldn’t connect. You can still use text.';
    default:
      return 'Speech recognition stopped. Try again or type your message.';
  }
}

export function useBrowserSpeech() {
  const capture = useRef<Capture | null>(null);
  const currentUtterance = useRef<SpeechSynthesisUtterance | null>(null);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [notice, setNotice] = useState('');
  const canListen = typeof recognitionConstructor() === 'function';
  const canSpeak = typeof window !== 'undefined' && typeof window.speechSynthesis?.speak === 'function' &&
    typeof SpeechSynthesisUtterance !== 'undefined';

  const releaseCapture = useCallback(() => {
    const previous = capture.current;
    capture.current = null;
    if (previous) clearCapture(previous);
  }, []);

  const releaseUtterance = useCallback(() => {
    const previous = currentUtterance.current;
    currentUtterance.current = null;
    if (previous) window.speechSynthesis.cancel();
  }, []);

  const stopSpeaking = useCallback(() => {
    releaseUtterance();
    setSpeaking(false);
  }, [releaseUtterance]);

  const stop = useCallback(() => {
    releaseCapture();
    stopSpeaking();
    setListening(false);
    setNotice('');
  }, [releaseCapture, stopSpeaking]);

  useEffect(() => () => {
    releaseCapture();
    releaseUtterance();
  }, [releaseCapture, releaseUtterance]);

  function listen(onDraft: (text: string) => void) {
    const Recognition = recognitionConstructor();
    if (!Recognition || capture.current) return;
    stopSpeaking();
    setNotice('');
    try {
      const recognition = new Recognition();
      recognition.lang = englishIndia;
      recognition.continuous = false;
      recognition.interimResults = false;
      const finish = (status: string) => {
        if (capture.current?.recognition !== recognition) return false;
        releaseCapture();
        setListening(false);
        setNotice(status);
        return true;
      };
      recognition.onresult = ({ results, resultIndex }) => {
        const result = results[resultIndex ?? 0];
        if (result?.isFinal === false) return;
        const text = result?.[0]?.transcript.trim();
        if (text && finish('Speech added to your message. Review it, then press Send.')) onDraft(text);
      };
      recognition.onerror = ({ error }) => { finish(recognitionError(error)); };
      recognition.onend = () => { finish(recognitionError('no-speech')); };
      capture.current = { recognition, timer: setTimeout(() => finish(recognitionError('no-speech')), 15_000) };
      setListening(true);
      recognition.start();
    } catch {
      releaseCapture();
      setListening(false);
      setNotice('The microphone couldn’t start. Check browser permissions or use text.');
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
      const finish = (failed = false) => {
        if (currentUtterance.current !== utterance) return;
        currentUtterance.current = null;
        setSpeaking(false);
        if (failed) setNotice('The browser couldn’t read that reply aloud. The reply is available in text.');
      };
      utterance.onend = () => finish();
      utterance.onerror = () => finish(true);
      currentUtterance.current = utterance;
      setSpeaking(true);
      synthesis.speak(utterance);
    } catch {
      releaseUtterance();
      setSpeaking(false);
      setNotice('The browser couldn’t read that reply aloud. The reply is available in text.');
    }
  }, [canSpeak, releaseUtterance, stopSpeaking]);

  const status = listening ? 'Listening for one message. Use Stop audio to interrupt.'
    : notice || (speaking ? 'Reading the receptionist’s reply.' : !canListen ? 'Microphone recognition is unavailable. Use the text fallback or guide.'
      : !canSpeak ? 'Reply audio is unavailable; all replies are shown in text.' : 'Press the microphone once per message, or type below.');

  return { canListen, canSpeak, listening, speaking, status, listen, speak, stop, stopSpeaking };
}
