import { useCallback, useEffect, useRef, useState } from 'react';
import { canRecordLocalSpeech, startLocalSpeechRecording } from './localSpeechRecording';
import { record, VoiceApiError } from './voiceApi';

type Phase = 'idle' | 'requesting' | 'recording' | 'finishing' | 'transcribing';
type Capture = { controller: AbortController; finish: () => void };

const states: Record<Phase, string> = {
  idle: 'Record up to 12 seconds at a time, or type a message.',
  requesting: 'Preparing the microphone. Allow access if your browser asks.',
  recording: 'Recording locally. Select Finish recording when you are done speaking.',
  finishing: 'Finishing the recording…',
  transcribing: 'Transcribing on this computer…',
};

function uploadError(error: unknown): string {
  if (error instanceof VoiceApiError) {
    switch (error.status) {
      case 400: return 'The recording could not be read. Try a shorter message or type it.';
      case 409: return 'The local speech preview changed. Reload this page before recording again, or use text.';
      case 429: return 'Local transcription is busy. Wait a moment and retry, or use text.';
    }
  }
  return 'Local transcription is unavailable. Check that the local speech service is running, or use text.';
}

export function useLocalSpeech(consentId: string | undefined) {
  const [accepted, setAccepted] = useState<string>();
  const [phase, setPhase] = useState<Phase>('idle');
  const [notice, setNotice] = useState('');
  const active = useRef<Capture | null>(null);
  const available = Boolean(consentId) && canRecordLocalSpeech();
  const enabled = available && accepted === consentId;

  const cancel = useCallback(() => {
    const capture = active.current;
    active.current = null;
    capture?.controller.abort();
  }, []);

  const stop = useCallback(() => {
    cancel();
    setPhase('idle');
    setNotice('');
  }, [cancel]);

  useEffect(() => {
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      cancel();
    };
  }, [cancel, stop]);

  useEffect(() => {
    if (!enabled) stop();
  }, [enabled, stop]);

  function optIn(checked: boolean) {
    if (!checked) stop();
    setAccepted(checked && available ? consentId : undefined);
  }

  async function start(onDraft: (text: string) => void, language?: 'auto' | 'en' | 'ta' | 'hi') {
    if (!enabled || !consentId || active.current) return;
    const controller = new AbortController();
    setPhase('requesting');
    setNotice('');
    const capture: Capture = { controller, finish: () => {} };
    active.current = capture;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let uploading = false;
    try {
      const recording = startLocalSpeechRecording({
        signal: controller.signal,
        onRecording: () => { if (active.current === capture) setPhase('recording'); },
      });
      capture.finish = recording.finish;
      const audio = await recording.audio;
      if (active.current !== capture) return;
      setPhase('transcribing');
      uploading = true;
      timeout = setTimeout(() => controller.abort(), 12_000);
      const path = language ? `/api/speech/local?language=${language}` : '/api/speech/local';
      const response = await fetch(path, {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
        signal: controller.signal, body: audio, headers: { 'X-Medicall-Speech-Consent': consentId },
      });
      if (!response.ok) throw new VoiceApiError(response.status, 'LOCAL_SPEECH_FAILED');
      const data: unknown = await response.json();
      if (active.current !== capture) return;
      if (!record(data) || typeof data.text !== 'string' || data.text.length > 500) {
        throw new VoiceApiError(0, 'INVALID_RESPONSE');
      }
      const text = data.text.trim();
      if (text) onDraft(text);
      setNotice(text ? 'Speech added to your message. Review it, then press Send.' : 'No speech was recognized. Try again or type your message.');
    } catch (error) {
      if (active.current !== capture) return;
      setNotice(controller.signal.aborted ? 'Local transcription timed out. Retry or type your message.'
        : uploading ? uploadError(error)
          : `${error instanceof Error ? error.message : 'Microphone recording failed.'} Check site permissions or your input device, then retry or use text.`);
    } finally {
      clearTimeout(timeout);
      if (active.current === capture) {
        active.current = null;
        setPhase('idle');
      }
    }
  }

  function finish() {
    if (phase !== 'recording' || !active.current) return;
    setPhase('finishing');
    active.current.finish();
  }

  return { available, enabled, phase, active: phase !== 'idle', status: notice || states[phase], optIn, start, finish, stop };
}
