import { ArrowRight, Mic, Square, Volume2 } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { FocusEvent, FormEvent } from 'react';
import { createBookingManagementApi } from './bookingManagementApi';
import { createVoiceConversation, DEMO_ALIAS, DEMO_PHONE } from './conversation';
import type { VoiceSnapshot } from './conversation';
import { ManageBooking } from './ManageBooking';
import { useBrowserSpeech } from './useBrowserSpeech';
import { useLocalPlayback } from './useLocalPlayback';
import { useLocalSpeech } from './useLocalSpeech';
import { createVoiceApi } from './voiceApi';
import { displayDay, istDay } from './voiceInputs';
import './voice-demo.css';

const starterActions = [
  { label: 'Ask about clinic hours', value: 'What are the clinic hours?' },
  { label: 'Check availability', value: 'Check availability' },
  { label: 'Book a demo appointment', value: 'Book an appointment' },
  { label: 'Request staff callback', value: 'Talk to staff' },
  { label: 'Try an emergency example', value: 'Demo example: I have chest pain.' },
];

const faqActions = [
  { label: 'Address', value: 'Where is the clinic?' },
  { label: 'Fees', value: 'What are the consultation fees?' },
  { label: 'Services', value: 'What services do you offer?' },
  { label: 'Contact', value: 'How can I reach reception?' },
  { label: 'Appointment policy', value: 'What is the appointment policy?' },
];

function guideStep({ flow, overview }: VoiceSnapshot) {
  switch (flow.step) {
    case 'doctor':
      return {
        title: 'Choose a doctor', hint: 'Pick a name from the clinic directory.',
        choices: (overview?.doctors ?? []).map(({ name }) => ({ label: name, value: name })),
      };
    case 'date': {
      const now = new Date();
      return {
        title: 'Choose a date', hint: 'Try one of these dates in IST, or type YYYY-MM-DD.',
        choices: ['Today', 'Tomorrow', 'Day after tomorrow'].map((label, offset) => ({
          label: `${label} · ${displayDay(istDay(now, offset))}`, value: istDay(now, offset),
        })),
      };
    }
    case 'slot':
      return {
        title: 'Choose an available time', hint: 'These times came from the demo schedule. All times are in IST.',
        choices: flow.slots.map((slot) => ({ label: slot, value: slot })),
      };
    case 'alias':
      return { title: 'Use a fictional name', hint: 'Use this example or type a made-up name.', choices: [{ label: DEMO_ALIAS, value: DEMO_ALIAS }] };
    case 'phone':
      return { title: 'Use a demo phone number', hint: 'Only 0000000000–0000000099 are accepted.', choices: [{ label: DEMO_PHONE, value: DEMO_PHONE }] };
    case 'confirm': {
      const label = `Confirm ${flow.details.kind}`;
      if (flow.attemptDuration !== undefined) {
        return { title: 'Check the save', hint: 'Check the demo dashboard, or confirm again to retry the same request.', choices: [{ label, value: label }] };
      }
      return { title: 'Review and confirm', hint: 'Check the details in the conversation before you save.', choices: [{ label, value: label }] };
    }
    default:
      return null;
  }
}

function DemoGuide({ snapshot, send: sendMessage, reset: resetConversation }: {
  snapshot: VoiceSnapshot; send: (message: string) => void; reset: () => void;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const resumeGuideFocus = useRef(false);
  const step = guideStep(snapshot);
  const pendingAction = snapshot.pending === 'availability' ? 'Cancel lookup'
    : snapshot.pending === 'review' ? 'Cancel request' : snapshot.pending === 'assistant' ? 'Stop waiting' : null;
  const pendingButton = useCallback((button: HTMLButtonElement | null) => {
    if (button) return () => { resumeGuideFocus.current = button.ownerDocument.activeElement === button; };
  }, []);

  useLayoutEffect(() => {
    if (snapshot.pending || !resumeGuideFocus.current) return;
    resumeGuideFocus.current = false;
    if (document.activeElement === document.body) (stepHeading.current ?? heading.current)?.focus();
  }, [snapshot.pending]);

  function send(message: string) {
    sendMessage(message);
    heading.current?.focus({ preventScroll: true });
  }

  function reset() {
    resetConversation();
    heading.current?.focus({ preventScroll: true });
  }

  return (
    <aside className="medical-voice__guide" aria-labelledby={headingId}>
      <h3 id={headingId} ref={heading} tabIndex={-1}>Try the guided demo</h3>
      {snapshot.flow.step === 'safety' ? (
        <div className="medical-voice__guide-step">
          <p>The conversation stopped. Start a new demo only if you’re trying a different synthetic scenario.</p>
          <button type="button" className="medical-voice__choice" onClick={reset}>Start new demo</button>
        </div>
      ) : snapshot.pending ? (
        <div className="medical-voice__guide-step">
          <p role="status">{snapshot.pending === 'availability' ? 'Checking the demo schedule…'
            : snapshot.pending === 'review' ? 'Preparing the details for review…'
            : snapshot.pending === 'assistant' ? 'Checking your question…' : 'Waiting for the demo server to confirm the save…'}</p>
          {pendingAction && <button ref={pendingButton} type="button" className="medical-voice__link" onClick={() => send('Cancel')}>{pendingAction}</button>}
        </div>
      ) : step ? (
        <div className="medical-voice__guide-step">
          <h4 ref={stepHeading} tabIndex={-1}>{step.title}</h4>
          <p>{step.hint}</p>
          <div className="medical-voice__choices">
            {step.choices.map(({ label, value }) => (
              <button type="button" className="medical-voice__choice" key={value} onClick={() => send(value)}>{label}</button>
            ))}
          </div>
          <div className="medical-voice__step-links">
            {snapshot.flow.step === 'slot' && <button type="button" className="medical-voice__link" onClick={() => send('Change date')}>Change date</button>}
            <button type="button" className="medical-voice__link" onClick={() => send('Cancel')}>
              {snapshot.flow.step === 'confirm' && snapshot.flow.attemptDuration !== undefined ? 'Stop retrying' : 'Cancel request'}
            </button>
          </div>
        </div>
      ) : (
        <>
          <p>Pick an example to send it, then follow the next prompt. No microphone needed.</p>
          <ul className="medical-voice__starter-list">
            {starterActions.map(({ label, value }) => (
              <li key={value}>
                <button type="button" onClick={() => send(value)}>
                  <span>{label}</span><ArrowRight size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <details className="medical-voice__more">
            <summary>More clinic questions</summary>
            <div className="medical-voice__choices">
              {faqActions.map(({ label, value }) => (
                <button type="button" className="medical-voice__choice" key={label} onClick={() => send(value)}>{label}</button>
              ))}
            </div>
          </details>
        </>
      )}
      <p className="medical-voice__guide-note">No real calls, transfers or appointments. This demo can’t give medical advice.</p>
    </aside>
  );
}

export function VoiceDemo() {
  const [services] = useState(() => {
    const api = createVoiceApi();
    return { conversation: createVoiceConversation(api), management: createBookingManagementApi(api.availability) };
  });
  const { conversation } = services;
  const snapshot = useSyncExternalStore(conversation.subscribe, conversation.getSnapshot, conversation.getSnapshot);
  const [draft, setDraft] = useState('');
  const [readAloudMode, setReadAloudMode] = useState<string | null>(null);
  const [managingBooking, setManagingBooking] = useState(false);
  const speech = useBrowserSpeech();
  const localSpeech = useLocalSpeech(snapshot.overview?.localSpeechConsentId);
  const playbackConsent = localSpeech.enabled && snapshot.overview?.localSpeechPlayback ? snapshot.overview.localSpeechConsentId : undefined;
  const localPlayback = useLocalPlayback(playbackConsent);
  const playbackMode = localSpeech.enabled ? playbackConsent : 'browser';
  const readAloud = readAloudMode !== null && readAloudMode === playbackMode;
  const { speak, available: canPlayLocally } = localPlayback;
  const speakReply = localSpeech.enabled ? speak : speech.speak;
  const titleId = useId();
  const inputId = useId();
  const speechId = useId();
  const input = useRef<HTMLInputElement>(null);
  const stopAudioButton = useRef<HTMLButtonElement>(null);
  const focusedAudioControl = useRef<HTMLButtonElement | null>(null);
  const readAloudButton = useRef<HTMLButtonElement>(null);
  const manageButton = useRef<HTMLButtonElement>(null);
  const wasManaging = useRef(false);
  const transcript = useRef<HTMLDivElement>(null);
  const safetyMessage = useRef<HTMLDivElement>(null);
  const spokenId = useRef(-1);
  const stopped = snapshot.flow.step === 'safety';
  const saving = snapshot.pending === 'booking' || snapshot.pending === 'callback';
  const latest = snapshot.messages[snapshot.messages.length - 1];
  const aiPreview = snapshot.overview?.aiPreview;
  const localPreview = aiPreview?.egress === 'loopback_fictional_prompts';
  const promptDisclosure = localPreview ? 'Fictional prompts may be sent to local Ollama on the server.'
    : `Only approved fictional examples may be sent to ${aiPreview?.provider === 'openai' ? 'OpenAI' : 'remote Ollama'}.`;
  const previewDisclosure = aiPreview ? `${promptDisclosure} The provider may also receive fictional clinic information and tool results.` : '';

  useEffect(() => {
    void conversation.load();
    return conversation.stop;
  }, [conversation]);

  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
    if (stopped) safetyMessage.current?.focus();
  }, [snapshot.messages, stopped]);

  useEffect(() => {
    if (wasManaging.current && !managingBooking) manageButton.current?.focus();
    wasManaging.current = managingBooking;
  }, [managingBooking]);

  useEffect(() => {
    if (!readAloud || latest.speaker !== 'receptionist' || spokenId.current === latest.id) return;
    spokenId.current = latest.id;
    if (!managingBooking && !localSpeech.active) speakReply(latest.text);
  }, [latest, localSpeech.active, managingBooking, readAloud, speakReply]);

  useEffect(() => {
    if (localPlayback.failed) setReadAloudMode(null);
  }, [localPlayback.failed]);

  function stopAudio() {
    speech.stop();
    localSpeech.stop();
    localPlayback.stop();
  }

  function stopAndMute() {
    stopAudio();
    setReadAloudMode(null);
  }

  function send(message: string) {
    if (!message.trim() || stopped) return;
    stopAudio();
    setDraft('');
    void conversation.send(message);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send(draft);
    input.current?.focus();
  }

  function reset() {
    stopAndMute();
    setDraft('');
    conversation.reset();
  }

  function playLatestReply() {
    const reply = [...snapshot.messages].reverse().find(({ speaker }) => speaker === 'receptionist');
    if (reply) {
      spokenId.current = reply.id;
      speakReply(reply.text);
    }
  }

  function toggleReplyAudio() {
    if (readAloud) {
      speech.stopSpeaking();
      localPlayback.stop();
      setReadAloudMode(null);
      return;
    }
    if (!playbackMode) return;
    stopAudio();
    setReadAloudMode(playbackMode);
    playLatestReply();
  }

  function startMicrophone() {
    function addToDraft(text: string) {
      setDraft((current) => [current.trimEnd(), text].filter(Boolean).join(' ').slice(0, 500));
      input.current?.focus();
    }

    if (!localSpeech.enabled) {
      speech.listen(addToDraft);
      return;
    }
    if (localSpeech.phase === 'recording') {
      localSpeech.finish();
      return;
    }
    speech.stop();
    localPlayback.stop();
    void localSpeech.start(addToDraft);
  }

  const microphoneLabel = localSpeech.enabled ? {
    idle: 'Record locally', requesting: 'Preparing microphone', recording: 'Finish recording',
    finishing: 'Finishing recording', transcribing: 'Transcribing',
  }[localSpeech.phase] : speech.capturePhase === 'requesting' ? 'Requesting microphone'
    : speech.capturePhase === 'listening' ? 'Listening'
      : speech.capturePhase === 'processing' ? 'Processing speech' : 'Start microphone';
  const microphoneDisabled = stopped || (localSpeech.enabled
    ? speech.capturing || (localSpeech.active && localSpeech.phase !== 'recording')
    : !speech.canListen || speech.capturing);
  const audioActive = readAloud || speech.capturing || speech.playing || localSpeech.active || localPlayback.active;

  useLayoutEffect(() => {
    const control = focusedAudioControl.current;
    if (!control?.disabled) return;
    focusedAudioControl.current = null;
    const { activeElement, body } = control.ownerDocument;
    if (activeElement !== control && activeElement !== body) return;
    const next = control !== stopAudioButton.current && audioActive ? stopAudioButton.current : input.current;
    next?.focus();
  }, [audioActive, microphoneDisabled]);

  function rememberAudioFocus(event: FocusEvent<HTMLButtonElement>) {
    focusedAudioControl.current = event.currentTarget;
  }

  function forgetAudioFocus(event: FocusEvent<HTMLButtonElement>) {
    if (!event.currentTarget.disabled && focusedAudioControl.current === event.currentTarget) focusedAudioControl.current = null;
  }

  return (
    <section className="medical-voice" aria-labelledby={titleId}>
      <header className="medical-voice__intro">
        <div>
          <h2 id={titleId}>Talk to the receptionist</h2>
          <p>Use your microphone, type a message, or pick a prompt. Use fictional details only.</p>
        </div>
        <span className="eyebrow">Browser simulation</span>
      </header>

      <div className="medical-voice__layout">
        <div className="medical-voice__conversation">
          <div className="medical-voice__bar">
            <div><h3>Demo conversation</h3><p>{snapshot.overview?.clinic.name ?? 'Automated receptionist'} · IST</p></div>
            <button type="button" className="medical-voice__reset" onClick={reset} disabled={saving}>
              Start over
            </button>
          </div>

          {snapshot.directory !== 'ready' && (
            <div className="medical-voice__directory">
              <span role="status">{snapshot.directory === 'loading' ? 'Loading the demo clinic directory…' : 'The demo clinic directory is temporarily unavailable.'}</span>
              {snapshot.directory === 'error' && <button type="button" className="medical-voice__link" onClick={() => { void conversation.load(); }}>Retry directory</button>}
            </div>
          )}

          <div className="medical-voice__transcript" role="log" aria-label="Demo conversation transcript" tabIndex={0} ref={transcript}>
            {snapshot.messages.map(({ id, speaker, text, safety }) => (
              <div key={id} className="medical-voice__turn" data-speaker={speaker} data-safety={safety || undefined}>
                <span className="medical-voice__speaker">{speaker === 'visitor' ? 'You' : 'Receptionist'}</span>
                {safety ? <div className="medical-voice__message" tabIndex={-1} ref={safetyMessage}>{text}</div> : <p className="medical-voice__message">{text}</p>}
              </div>
            ))}
          </div>

          {snapshot.bookingCode && <div className="medical-voice__booking-code">
            <p role="status">Demo booking code ready. <span>Keep it private to manage this booking in the same browser.</span></p>
            <code aria-label="Demo booking code">{snapshot.bookingCode}</code>
          </div>}

          <div className="medical-voice__controls">
            {aiPreview && (
              <label className="medical-voice__ai-option">
                <input type="checkbox" checked={snapshot.aiEnabled} disabled={stopped}
                  onChange={(event) => conversation.setAiEnabled(event.target.checked)} />
                <span>{localPreview ? 'Try AI with fictional prompts.' : 'Try AI on the example prompts.'} {previewDisclosure}</span>
              </label>
            )}
            {localSpeech.available && (
              <>
                <label className="medical-voice__ai-option">
                  <input type="checkbox" checked={localSpeech.enabled} disabled={stopped || speech.capturing || localSpeech.active}
                    onChange={(event) => { stopAndMute(); localSpeech.optIn(event.target.checked); }} aria-describedby={`${speechId}-privacy`} />
                  <span>Use local English transcription</span>
                </label>
                <p className="medical-voice__audio-note" id={`${speechId}-privacy`}>Audio stays on this computer and is transcribed after you finish. Record fictional examples only.</p>
              </>
            )}
            {!localSpeech.enabled && <p className="medical-voice__audio-note">Your browser vendor may process microphone audio.</p>}
            {localSpeech.enabled && <p className="medical-voice__audio-note">{canPlayLocally
              ? 'Read-aloud uses a local English voice. Reply text and audio stay on this computer.'
              : 'Local read-aloud is unavailable. You can read replies in the conversation.'}</p>}
            <div className="medical-voice__audio" role="group" aria-label="Voice controls">
              <button type="button" onClick={startMicrophone} disabled={microphoneDisabled} onFocus={rememberAudioFocus} onBlur={forgetAudioFocus}>
                <Mic size={17} aria-hidden="true" /> {microphoneLabel}
              </button>
              {!localSpeech.active && <button ref={readAloudButton} type="button" aria-pressed={readAloud} onClick={toggleReplyAudio}
                disabled={!(localSpeech.enabled ? canPlayLocally : speech.canSpeak) || speech.capturing}>
                <Volume2 size={17} aria-hidden="true" /> {localSpeech.enabled ? 'Read replies aloud locally' : 'Read replies aloud'}
              </button>}
              {localSpeech.enabled && readAloud && !localSpeech.active && (localPlayback.needsGesture || localPlayback.busy) && (
                <button type="button" onClick={() => {
                  readAloudButton.current?.focus();
                  if (localPlayback.needsGesture) localPlayback.play();
                  else playLatestReply();
                }}>{localPlayback.needsGesture ? 'Play reply' : 'Retry reply audio'}</button>
              )}
              <button ref={stopAudioButton} type="button" onClick={stopAndMute} disabled={!audioActive} onFocus={rememberAudioFocus} onBlur={forgetAudioFocus}>
                <Square size={14} aria-hidden="true" /> Stop audio
              </button>
            </div>
            <p className="medical-voice__speech-status" id={speechId} role="status">{(localSpeech.enabled && localPlayback.status) ||
              (stopped ? 'This demo conversation ended.' : localSpeech.enabled ? localSpeech.status : speech.status)}</p>
            <form className="medical-voice__form" onSubmit={submit}>
              <label htmlFor={inputId}>Your message</label>
              <div className="medical-voice__compose">
                <input id={inputId} ref={input} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={500}
                  placeholder="Type a message…" autoComplete="off" disabled={stopped} aria-describedby={speechId} />
                <button className="btn btn-primary" type="submit" disabled={stopped || !draft.trim()}>Send <ArrowRight size={15} aria-hidden="true" /></button>
              </div>
            </form>
          </div>
        </div>

        <div className="medical-voice__guide-column">
          <DemoGuide snapshot={snapshot} send={send} reset={reset} />
          <button ref={manageButton} className="btn btn-secondary" type="button" disabled={saving || stopped || snapshot.directory !== 'ready'} onClick={() => {
            stopAudio();
            setManagingBooking(true);
          }}>Manage demo booking</button>
        </div>
      </div>
      {managingBooking && <ManageBooking initialCode={snapshot.bookingCode ?? undefined} api={services.management}
        doctorName={(id) => snapshot.overview?.doctors.find((doctor) => doctor.id === id)?.name ?? ''} onClose={() => setManagingBooking(false)} />}
      <div className="medical-voice__privacy">
        <div>
          <h3>Privacy</h3>
          <p><strong>Synthetic data only.</strong> Don’t share real names, phone numbers or health details. Guided mode sends demo records and outcome metadata, not recordings or conversation text.{localSpeech.available && ' The optional local speech preview sends recordings for transcription and, if enabled, receptionist replies for read-aloud to the local demo server.'}{aiPreview && ` In the optional AI preview, only messages you submit at the start of a request go to the app server. ${previewDisclosure}`}</p>
        </div>
        <div>
          <h3>Speech and safety</h3>
          <p>Guided replies work without AI. Browser speech uses English (India) when supported; Tamil is unvalidated. Use the English text fallback or guide.</p>
          <p>For an emergency, contact your local emergency services. Don’t wait for this demo.</p>
        </div>
      </div>
    </section>
  );
}
