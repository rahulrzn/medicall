import { createVoiceRequest, invalidResponse, record, uuidV4 } from './voiceApi';
import type { ReviewRequest } from './voiceApi';

export const voiceLanguages = { en: 'English', ta: 'தமிழ் · Tamil', hi: 'हिन्दी · Hindi' } as const;
export type ReplyLanguage = keyof typeof voiceLanguages;
export type VoiceLanguage = ReplyLanguage | 'auto';
type VoiceStatus = { configured: false } | { configured: true; speechConsent: string | null; playback: boolean; languages: ReplyLanguage[];
  modelReady: boolean | null; speechReady: boolean | null };
export type VoiceProposal = { id: string } & ReviewRequest;
type VoiceReply = { kind: 'answer' | 'review' | 'unresolved' | 'safety'; language: ReplyLanguage; text: string; proposal?: VoiceProposal };

const request = createVoiceRequest();
export const containsBookingCode = /[a-f0-9]{32}/iu;

function isLanguage(value: unknown): value is ReplyLanguage {
  return typeof value === 'string' && Object.hasOwn(voiceLanguages, value);
}

function parseProposal(raw: unknown): VoiceProposal {
  if (!record(raw) || typeof raw.id !== 'string' || !uuidV4.test(raw.id) || !record(raw.readback)) return invalidResponse();
  const { action, id, readback } = raw;
  const { doctorId, date, time, patientName, callerName, phone, reason } = readback;
  if (typeof phone !== 'string' || !/^00000000\d\d$/u.test(phone)) return invalidResponse();
  if (action === 'book_appointment' && typeof doctorId === 'string' && typeof patientName === 'string' &&
    typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(date) && typeof time === 'string' && /^\d{2}:\d{2}$/u.test(time)) {
    return { id, action, details: { doctorId, date, time, patientName, phone } };
  }
  if (action === 'create_callback' && typeof callerName === 'string' && (reason === 'appointment' || reason === 'staff' || reason === 'other')) {
    return { id, action, details: { callerName, phone, reason } };
  }
  return invalidResponse();
}

export const localVoiceApi = {
  async status(signal: AbortSignal): Promise<VoiceStatus> {
    const raw = await request('/api/voice/status', undefined, signal);
    if (!record(raw)) return invalidResponse();
    if (raw.configured === false) return { configured: false };
    if (raw.configured !== true || !Array.isArray(raw.languages) || !raw.languages.every(isLanguage) ||
      (raw.speechConsent !== null && typeof raw.speechConsent !== 'string') || typeof raw.playback !== 'boolean') return invalidResponse();
    return { configured: true, speechConsent: raw.speechConsent, playback: raw.playback, languages: raw.languages,
      modelReady: typeof raw.modelReady === 'boolean' ? raw.modelReady : null,
      speechReady: typeof raw.speechReady === 'boolean' ? raw.speechReady : null };
  },
  async turn(conversationId: string, message: string, language: VoiceLanguage, signal: AbortSignal): Promise<VoiceReply> {
    const raw = await request('/api/voice/turn', { conversationId, message, language, synthetic: true }, signal, 32_000);
    if (!record(raw) || !isLanguage(raw.language) || typeof raw.text !== 'string' || !raw.text.trim() || raw.text.length > 4096 ||
      (raw.kind !== 'answer' && raw.kind !== 'review' && raw.kind !== 'unresolved' && raw.kind !== 'safety')) return invalidResponse();
    const { kind, language: replyLanguage, text } = raw;
    return { kind, language: replyLanguage, text, proposal: kind === 'review' ? parseProposal(raw.proposal) : undefined };
  },
  reset(conversationId: string) {
    return request('/api/voice/reset', { conversationId, synthetic: true });
  },
};
