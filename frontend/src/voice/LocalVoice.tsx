import { Mic, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { formatDate } from '../dates';
import { createBookingManagementApi } from './bookingManagementApi';
import { containsBookingCode, localVoiceApi, voiceLanguages } from './localVoiceApi';
import type { ReplyLanguage, VoiceLanguage, VoiceProposal } from './localVoiceApi';
import { ManageBooking } from './ManageBooking';
import { useLocalPlayback } from './useLocalPlayback';
import { useLocalSpeech } from './useLocalSpeech';
import { createVoiceApi, VoiceApiError } from './voiceApi';
import type { Doctor } from './voiceApi';
import './voice-demo.css';

const voiceApi = createVoiceApi();
const managementApi = createBookingManagementApi(voiceApi.availability);
type ServiceStatus = Awaited<ReturnType<typeof localVoiceApi.status>>;
type Line = { text: string; speaker: 'visitor' | 'receptionist'; language?: ReplyLanguage; safety?: boolean };
type Review = { proposal: VoiceProposal; language: ReplyLanguage; retrySeconds?: number };
const outcomes = {
  en: { booking: 'Appointment saved.', callback: 'Callback request saved. A call back is not guaranteed.' },
  ta: { booking: 'முன்பதிவு சேமிக்கப்பட்டது.', callback: 'திரும்ப அழைக்கும் கோரிக்கை சேமிக்கப்பட்டது. அழைப்பு உறுதி இல்லை.' },
  hi: { booking: 'अपॉइंटमेंट दर्ज हो गया है।', callback: 'वापस कॉल करने का अनुरोध दर्ज हुआ। कॉल की गारंटी नहीं है।' },
};
const reasons = { appointment: 'Appointment help', staff: 'Speak with clinic staff', other: 'Other enquiry' };

function turnError(error: unknown) {
  if (error instanceof VoiceApiError) {
    if (error.status === 429) return 'The model is busy. Wait a moment, then send again.';
    if (error.status === 503 || error.status === 504) return 'The local model did not respond. Check Ollama and the downloaded model, then send again.';
    if (error.status === 401) return 'Your workspace session expired. Reload this page to connect again.';
  }
  return 'Could not get a reply. Your draft is still here; try sending again.';
}

function ReviewDetails({ proposal, doctorName }: { proposal: VoiceProposal; doctorName: (id: string) => string }) {
  if (proposal.action === 'book_appointment') {
    const { patientName, phone, doctorId, date, time } = proposal.details;
    return <dl><dt>Patient</dt><dd>{patientName} · {phone}</dd><dt>Doctor</dt><dd>{doctorName(doctorId)}</dd>
      <dt>When</dt><dd><time dateTime={`${date}T${time}+05:30`}>{formatDate(date)} at {time} IST</time></dd></dl>;
  }
  const { callerName, phone, reason } = proposal.details;
  return <dl><dt>Caller</dt><dd>{callerName} · {phone}</dd><dt>Reason</dt><dd>{reasons[reason]}</dd></dl>;
}

export default function LocalVoice() {
  const [service, setService] = useState<ServiceStatus | 'error'>();
  const [checking, setChecking] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [accepted, setAccepted] = useState(false);
  const [language, setLanguage] = useState<VoiceLanguage>('auto');
  const [readAloud, setReadAloud] = useState(true);
  const [draft, setDraft] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<'turn' | 'save' | null>(null);
  const [review, setReview] = useState<Review>();
  const [bookingCode, setBookingCode] = useState<string>();
  const [managing, setManaging] = useState(false);
  const conversation = useRef({ id: '', started: 0 });
  const active = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const ready = service && service !== 'error' && service.configured ? service : null;
  const speechConsent = ready?.speechReady === false ? undefined : ready?.speechConsent ?? undefined;
  const speech = useLocalSpeech(speechConsent);
  const playback = useLocalPlayback(accepted && ready?.playback ? speechConsent : undefined);
  const draftLocked = !ready || !accepted || Boolean(busy) || speech.active || review?.retrySeconds !== undefined;
  const lastReply = lines.findLast((line) => line.speaker === 'receptionist');

  useEffect(() => {
    const controller = new AbortController();
    void localVoiceApi.status(controller.signal).then(
      (result) => { if (!controller.signal.aborted) setService(result); },
      () => { if (!controller.signal.aborted) setService('error'); },
    ).finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    const controller = new AbortController();
    void voiceApi.overview(controller.signal).then(({ doctors: available }) => setDoctors(available), () => undefined);
    const stop = () => {
      active.current?.abort();
      const { id } = conversation.current;
      conversation.current = { id: '', started: 0 };
      if (id) void localVoiceApi.reset(id).catch(() => undefined);
    };
    const pageHide = (event: PageTransitionEvent) => { if (!event.persisted) stop(); };
    window.addEventListener('pagehide', pageHide);
    return () => { controller.abort(); window.removeEventListener('pagehide', pageHide); stop(); };
  }, []);

  useEffect(() => {
    const log = transcript.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [lines]);

  function doctorName(id: string) { return doctors.find((doctor) => doctor.id === id)?.name ?? `Doctor ${id}`; }

  function reply(text: string, replyLanguage: ReplyLanguage, safety = false) {
    setLines((current) => [...current.slice(-29), { speaker: 'receptionist', text, language: replyLanguage, safety }]);
    if (readAloud) playback.speak(text, replyLanguage);
  }

  function stopAudio() {
    speech.stop();
    playback.stop();
  }

  function stopTurn() {
    stopAudio();
    if (busy === 'turn') {
      active.current?.abort();
      active.current = null;
      setBusy(null);
      setNotice('Stopped. Your message is still in the composer.');
    }
  }

  async function send(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if (draftLocked || !message || active.current) return;
    if (containsBookingCode.test(message)) {
      setDraft('');
      setNotice('Enter booking codes only in Manage booking. The code was not sent.');
      return;
    }
    if (!globalThis.crypto?.randomUUID) {
      setNotice('Open Medicall directly on its local setup address to continue.');
      return;
    }
    if (!conversation.current.id) conversation.current = { id: crypto.randomUUID(), started: Date.now() };
    stopAudio();
    const controller = new AbortController();
    active.current = controller;
    setBusy('turn');
    setNotice('');
    const previousReview = review;
    setReview(undefined);
    try {
      if (previousReview) await voiceApi.discard({ conversationId: conversation.current.id, proposalId: previousReview.proposal.id });
      if (controller.signal.aborted) return;
      const result = await localVoiceApi.turn(conversation.current.id, message, language, controller.signal);
      if (controller.signal.aborted) return;
      setDraft('');
      setLines((current) => [...current.slice(-28), { speaker: 'visitor', text: message }]);
      reply(result.text, result.language, result.kind === 'safety');
      if (result.proposal) setReview({ proposal: result.proposal, language: result.language });
    } catch (error) {
      if (!controller.signal.aborted) setNotice(turnError(error));
    } finally {
      if (active.current === controller) { active.current = null; setBusy(null); }
    }
  }

  async function confirm() {
    if (!review || busy || speech.active || active.current) return;
    stopAudio();
    const controller = new AbortController();
    const duration = review.retrySeconds ?? Math.min(3600, Math.max(0, Math.round((Date.now() - conversation.current.started) / 1000)));
    active.current = controller;
    setBusy('save');
    setNotice('');
    try {
      const result = await voiceApi.confirm({ conversationId: conversation.current.id, proposalId: review.proposal.id }, duration, controller.signal);
      if (controller.signal.aborted) return;
      setReview(undefined);
      if (result.bookingCode) setBookingCode(result.bookingCode);
      const copy = outcomes[review.language];
      reply(review.proposal.action === 'book_appointment' ? copy.booking : copy.callback, review.language);
    } catch (error) {
      if (controller.signal.aborted) return;
      const rejected = error instanceof VoiceApiError && error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status);
      setReview(rejected ? undefined : { ...review, retrySeconds: duration });
      setNotice(rejected ? 'That review no longer works. Check the details or ask for a different time.'
        : 'We couldn’t verify the save. Retry this confirmation to check it without creating another record.');
    } finally {
      if (active.current === controller) { active.current = null; setBusy(null); }
    }
  }

  function clearConversation() {
    stopTurn();
    const { id } = conversation.current;
    conversation.current = { id: '', started: 0 };
    setDraft(''); setLines([]); setNotice(''); setReview(undefined); setBookingCode(undefined);
    if (id) void localVoiceApi.reset(id).catch(() => undefined);
  }

  const microphoneLabel = speech.phase === 'recording' ? 'Finish recording' : 'Record message';
  const activity = busy === 'turn' ? 'Waiting for the local model…' : busy === 'save' ? 'Saving reviewed details…'
    : speech.active ? speech.status : playback.status || (speech.enabled ? speech.status : '');

  return <section className="medical-voice medical-voice__layout" aria-label="Local voice workspace">
    <div className="medical-voice__conversation">
      <div className="medical-voice__bar"><h2>Conversation</h2><button className="medical-voice__reset" type="button" onClick={clearConversation}
        disabled={(!lines.length && !draft && !busy && !speech.active) || busy === 'save' || review?.retrySeconds !== undefined}>Start over</button></div>
      <div className="medical-voice__transcript" role="log" aria-label="Receptionist conversation" tabIndex={0} ref={transcript}>
        {lines.length === 0 && <p className="medical-voice__directory">{ready ? 'Ask a question about the clinic, appointments or callbacks.' : 'Your conversation appears here when local AI is configured.'}</p>}
        {lines.map((line, index) => <div className="medical-voice__turn" key={index} data-speaker={line.speaker} data-safety={line.safety || undefined}>
          <span className="medical-voice__speaker">{line.speaker === 'visitor' ? 'You' : 'Medicall'}</span>
          <p className="medical-voice__message" lang={line.language}>{line.text}</p>
        </div>)}
      </div>
      {bookingCode && <div className="medical-voice__booking-code"><strong>Booking code</strong><code aria-label="Booking code">{bookingCode}</code>
        <span>Keep it private. Use it in this browser to manage this booking.</span></div>}
      {review && <section className="medical-voice__review" aria-label="Unsaved request">
        <h3>{review.proposal.action === 'book_appointment' ? 'Review appointment' : 'Review callback'}</h3>
        <ReviewDetails proposal={review.proposal} doctorName={doctorName} />
        <div className="medical-voice__audio">
          <button type="button" onClick={() => void confirm()} disabled={Boolean(busy) || speech.active}>
            {review.retrySeconds !== undefined ? 'Retry confirmation' : review.proposal.action === 'book_appointment' ? 'Confirm appointment' : 'Confirm callback'}
          </button>
          {review.retrySeconds === undefined && <button type="button" disabled={Boolean(busy) || speech.active} onClick={() => {
            setReview(undefined);
            void voiceApi.discard({ conversationId: conversation.current.id, proposalId: review.proposal.id }).catch(() => undefined);
            setNotice('Review discarded. Send a correction if you want to continue.');
            input.current?.focus();
          }}>Discard review</button>}
        </div>
      </section>}
      <div className="medical-voice__controls">
        <div className="medical-voice__audio" role="group" aria-label="Voice controls">
          <button type="button" disabled={speech.phase !== 'recording' && (Boolean(busy) || speech.active || !speech.enabled || review?.retrySeconds !== undefined)} onClick={() => {
            if (speech.phase === 'recording') { speech.finish(); return; }
            setNotice(''); playback.stop();
            void speech.start(setDraft, language);
          }}><Mic size={16} aria-hidden="true" />{microphoneLabel}</button>
          <button type="button" disabled={busy !== 'turn' && !speech.active && !playback.active} onClick={stopTurn}><Square size={13} aria-hidden="true" />Stop</button>
          {playback.available && lastReply && <button type="button" disabled={Boolean(busy) || speech.active || (playback.active && !playback.needsGesture)} onClick={() => {
            if (playback.needsGesture) playback.play();
            else playback.speak(lastReply.text, lastReply.language);
          }}>{playback.failed || playback.busy ? 'Retry reply audio' : 'Play last reply'}</button>}
        </div>
        <p className="medical-voice__speech-status" role="status">{activity}</p>
        {notice && <p className="medical-voice__notice" role="alert">{notice}</p>}
        <form className="medical-voice__form" onSubmit={send}>
          <label htmlFor="voice-message">Your message</label>
          <div className="medical-voice__compose">
            <input id="voice-message" ref={input} value={draft} onChange={(event) => setDraft(event.target.value)} autoComplete="off" maxLength={500}
              placeholder="Type or review a transcript…" disabled={draftLocked} />
            <button className="btn btn-primary" type="submit" disabled={draftLocked || !draft.trim()}>Send</button>
          </div>
        </form>
      </div>
    </div>
    <aside className="medical-voice__guide-column" aria-label="Voice setup and booking management">
      <div className="medical-voice__guide">
        <h2>On this computer</h2>
        <p role="status">{checking ? 'Checking local services…' : service === 'error' ? 'Could not check local voice status.' : !ready
          ? 'Local voice is not configured. Start Medicall natively on 127.0.0.1 with a local Ollama model.'
          : ready.modelReady === false ? 'Ollama or the configured model is unavailable. Start Ollama, download the model, then check again.'
            : ready.modelReady ? 'The configured model is installed in local Ollama.' : 'Local AI is configured; model reachability is not known.'}</p>
        {ready && <p>{!ready.speechConsent ? 'Speech is not configured. You can type instead.' : !speech.available && ready.speechReady !== false
          ? 'This browser cannot record here. Try current Chrome or Edge directly on the local address, or type instead.'
          : ready.speechReady === false ? 'The local speech service is unavailable. Start it and check again, or type instead.'
            : 'Speech is processed here after each recording. No browser or cloud speech fallback.'}</p>}
        <button className="medical-voice__link" type="button" disabled={checking || Boolean(busy) || speech.active || playback.active} onClick={() => {
          setChecking(true); setAttempt((previous) => previous + 1);
        }}>Check services again</button>
        {ready && <>
          <label className="medical-voice__ai-option"><input type="checkbox" checked={accepted} disabled={Boolean(busy) || review?.retrySeconds !== undefined} onChange={(event) => {
            const value = event.target.checked;
            if (!value) clearConversation();
            speech.optIn(value);
            setAccepted(value);
          }} /> I will use fictional details only</label>
          <label className="medical-voice__language" htmlFor="voice-language">Conversation language
            <select id="voice-language" value={language} disabled={Boolean(busy) || speech.active} onChange={(event) => setLanguage(event.target.value as VoiceLanguage)}>
              <option value="auto">Auto-detect</option>
              {ready.languages.map((option) => <option key={option} value={option} lang={option}>{voiceLanguages[option]}</option>)}
            </select>
          </label>
          {playback.available && <label className="medical-voice__ai-option"><input type="checkbox" checked={readAloud} disabled={Boolean(busy)} onChange={(event) => {
            setReadAloud(event.target.checked);
            if (!event.target.checked) playback.stop();
          }} /> Read replies aloud</label>}
          <p>Review transcriptions and booking details before sending or confirming. For an emergency, contact local emergency services; do not wait for Medicall.</p>
        </>}
      </div>
      <button className="btn btn-secondary" type="button" disabled={Boolean(busy) || review?.retrySeconds !== undefined} onClick={() => { stopAudio(); setManaging(true); }}>Manage booking</button>
    </aside>
    {managing && <ManageBooking api={managementApi} initialCode={bookingCode} doctorName={doctorName} onClose={() => setManaging(false)} />}
  </section>;
}
