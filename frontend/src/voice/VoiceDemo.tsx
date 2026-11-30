import {
  AudioLines, CalendarDays, ChevronRight, Clock3, Headphones, MessageCircle, Mic, PhoneIncoming, RotateCcw,
  Send, Shield, Square, TriangleAlert, Volume2,
} from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { createVoiceConversation, DEMO_ALIAS, DEMO_PHONE } from './conversation';
import type { VoiceSnapshot } from './conversation';
import { useBrowserSpeech } from './useBrowserSpeech';
import { createVoiceApi } from './voiceApi';
import { displayDay, istDay } from './voiceInputs';
import './voice-demo.css';

const starterActions = [
  { label: 'Ask about clinic hours', value: 'What are the clinic hours?', icon: Clock3 },
  { label: 'Check availability', value: 'Check availability', icon: CalendarDays },
  { label: 'Book a demo appointment', value: 'Book an appointment', icon: CalendarDays },
  { label: 'Request staff callback', value: 'Talk to staff', icon: PhoneIncoming },
  { label: 'Try an emergency example', value: 'Demo example: I have chest pain.', icon: TriangleAlert },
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
  const step = guideStep(snapshot);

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
          <p role="status">{snapshot.pending === 'availability' ? 'Checking the demo schedule…' : 'Waiting for the demo server to confirm the save…'}</p>
          {snapshot.pending === 'availability' && <button type="button" className="medical-voice__link" onClick={() => send('Cancel')}>Cancel lookup</button>}
        </div>
      ) : step ? (
        <div className="medical-voice__guide-step">
          <h4>{step.title}</h4>
          <p>{step.hint}</p>
          <div className="medical-voice__choices">
            {step.choices.map(({ label, value }) => (
              <button type="button" className="medical-voice__choice" key={value} onClick={() => send(value)}>{label}</button>
            ))}
          </div>
          <div className="medical-voice__step-links">
            {snapshot.flow.step === 'slot' && <button type="button" className="medical-voice__link" onClick={() => send('Change date')}>Change date</button>}
            <button type="button" className="medical-voice__link" onClick={() => send('Cancel')}>Cancel request</button>
          </div>
        </div>
      ) : (
        <>
          <p>Pick an example to send it, then follow the next prompt. No microphone needed.</p>
          <ul className="medical-voice__starter-list">
            {starterActions.map(({ label, value, icon: Icon }) => (
              <li key={value}>
                <button type="button" onClick={() => send(value)}>
                  <Icon size={17} aria-hidden="true" /><span>{label}</span><ChevronRight size={15} aria-hidden="true" />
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
  const [conversation] = useState(() => createVoiceConversation(createVoiceApi()));
  const snapshot = useSyncExternalStore(conversation.subscribe, conversation.getSnapshot, conversation.getSnapshot);
  const [draft, setDraft] = useState('');
  const [readAloud, setReadAloud] = useState(false);
  const speech = useBrowserSpeech();
  const { speak } = speech;
  const titleId = useId();
  const inputId = useId();
  const speechId = useId();
  const input = useRef<HTMLInputElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const safetyMessage = useRef<HTMLDivElement>(null);
  const spokenId = useRef(-1);
  const stopped = snapshot.flow.step === 'safety';
  const saving = snapshot.pending === 'booking' || snapshot.pending === 'callback';
  const latest = snapshot.messages[snapshot.messages.length - 1];

  useEffect(() => {
    void conversation.load();
    return conversation.stop;
  }, [conversation]);

  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
    if (stopped) safetyMessage.current?.focus();
  }, [snapshot.messages, stopped]);

  useEffect(() => {
    if (!readAloud || latest.speaker !== 'receptionist' || spokenId.current === latest.id) return;
    spokenId.current = latest.id;
    speak(latest.text);
  }, [latest, readAloud, speak]);

  function send(message: string) {
    if (!message.trim() || stopped) return;
    speech.stop();
    setDraft('');
    void conversation.send(message);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    send(draft);
    input.current?.focus();
  }

  function reset() {
    speech.stop();
    setDraft('');
    conversation.reset();
  }

  function toggleReplyAudio() {
    if (readAloud) {
      speech.stopSpeaking();
      setReadAloud(false);
      return;
    }
    speech.stop();
    setReadAloud(true);
    const reply = [...snapshot.messages].reverse().find(({ speaker }) => speaker === 'receptionist');
    if (reply) {
      spokenId.current = reply.id;
      speak(reply.text);
    }
  }

  function startMicrophone() {
    speech.listen((text) => {
      setDraft(text.slice(0, 500));
      input.current?.focus();
    });
  }

  return (
    <section className="medical-voice" aria-labelledby={titleId}>
      <header className="medical-voice__intro">
        <div>
          <h2 id={titleId}>Talk to the receptionist</h2>
          <p>A simulated call with the automated front desk. Replies follow preset rules, not an external AI service.</p>
        </div>
        <span className="medical-voice__tag"><AudioLines size={16} aria-hidden="true" /> Browser simulation</span>
      </header>

      <div className="medical-voice__privacy">
        <Shield size={19} aria-hidden="true" />
        <div>
          <p><strong>Synthetic data only.</strong> Don’t share real names, phone numbers or health details. The medicall server receives no recordings or conversation transcript, only demo records and outcome metadata.</p>
          <p>Your browser vendor may process microphone audio. Speech uses English (India) when supported. Tamil speech and conversation are unvalidated; use the English text fallback or guide.</p>
        </div>
      </div>

      <div className="medical-voice__layout">
        <div className="medical-voice__conversation">
          <div className="medical-voice__bar">
            <div className="medical-voice__bar-title">
              <span className="medical-voice__mark"><Headphones size={21} aria-hidden="true" /></span>
              <div><h3>Demo conversation</h3><p>{snapshot.overview?.clinic.name ?? 'Automated receptionist'} · IST</p></div>
            </div>
            <button type="button" className="medical-voice__reset" onClick={reset} disabled={saving}>
              <RotateCcw size={15} aria-hidden="true" /> Start over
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
                {safety ? <div className="medical-voice__bubble" tabIndex={-1} ref={safetyMessage}>{text}</div> : <p className="medical-voice__bubble">{text}</p>}
              </div>
            ))}
          </div>

          <div className="medical-voice__controls">
            <div className="medical-voice__audio" role="group" aria-label="Voice controls">
              <button type="button" onClick={startMicrophone} disabled={!speech.canListen || speech.listening || stopped}>
                <Mic size={17} aria-hidden="true" /> {speech.listening ? 'Listening' : 'Start microphone'}
              </button>
              <button type="button" aria-pressed={readAloud} onClick={toggleReplyAudio} disabled={!speech.canSpeak}>
                <Volume2 size={17} aria-hidden="true" /> Read replies aloud
              </button>
              <button type="button" onClick={speech.stop} disabled={!speech.listening && !speech.speaking}>
                <Square size={14} aria-hidden="true" /> Stop audio
              </button>
            </div>
            <p className="medical-voice__speech-status" id={speechId} role="status">{stopped ? 'This demo conversation ended.' : speech.status}</p>
            <form className="medical-voice__form" onSubmit={submit}>
              <label htmlFor={inputId}>Your message</label>
              <div className="medical-voice__compose">
                <input id={inputId} ref={input} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={500}
                  placeholder="Type a message…" autoComplete="off" disabled={stopped} aria-describedby={speechId} />
                <button type="submit" disabled={stopped || !draft.trim()}><Send size={17} aria-hidden="true" /> Send</button>
              </div>
            </form>
          </div>
        </div>

        <DemoGuide snapshot={snapshot} send={send} reset={reset} />
      </div>
      <p className="medical-voice__limits"><MessageCircle size={16} aria-hidden="true" /> For an emergency, contact your local emergency services. Don’t wait for this demo.</p>
    </section>
  );
}
