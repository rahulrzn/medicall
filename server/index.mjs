import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openStore } from './data.mjs';
import { createApp, DEFAULT_DIST } from './http.mjs';
import { createReceptionist } from './ai/receptionist.mjs';
import { loadReceptionistConfig } from './ai/config.mjs';
import { openStaffAuditFile } from './auth/audit-file.mjs';
import { loadStaffConfig } from './auth/config.mjs';
import { loadTrustedProxy } from './trusted-proxy.mjs';
import { createLocalSpeechProvider, directLoopbackFetch } from './voice/local.mjs';
import { createOllamaProvider } from './ai/providers/ollama.mjs';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8080);
const databasePath = process.env.DB_PATH === ':memory:' ? ':memory:' : resolve(process.env.DB_PATH || 'data/medicall.sqlite');
const onRender = process.env.RENDER === 'true';
const configuredOrigin = process.env.PUBLIC_ORIGIN;
const publicOrigin = configuredOrigin || (onRender ? process.env.RENDER_EXTERNAL_URL : undefined);

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Set PORT to a valid port number.');
if ((publicOrigin || onRender) && (!publicOrigin?.startsWith('https://') || URL.parse(publicOrigin)?.origin !== publicOrigin)) {
  const setting = onRender && !configuredOrigin ? 'RENDER_EXTERNAL_URL or PUBLIC_ORIGIN' : 'PUBLIC_ORIGIN';
  throw new Error(`Set ${setting} to the exact HTTPS origin, without a trailing slash.`);
}
const ai = loadReceptionistConfig({ host, publicOrigin });
const trustedProxy = loadTrustedProxy({ token: process.env.MEDICALL_TRUSTED_PROXY_TOKEN, host, publicOrigin });
const localSpeechUrl = process.env.MEDICALL_LOCAL_SPEECH_URL;
if (localSpeechUrl && (publicOrigin || !['127.0.0.1', '::1'].includes(host))) {
  throw new Error('Local speech preview requires a loopback-only Node server.');
}
const localSpeech = localSpeechUrl ? createLocalSpeechProvider({ baseUrl: localSpeechUrl }) : undefined;
const localVoiceModel = process.env.MEDICALL_LOCAL_VOICE_MODEL;
const localVoiceUrl = process.env.MEDICALL_LOCAL_VOICE_OLLAMA_URL || 'http://127.0.0.1:11434';
if (localVoiceModel && (publicOrigin || !['127.0.0.1', '::1'].includes(host) || !/^http:\/\/127\.0\.0\.1(?::[1-9][0-9]{0,4})?$/u.test(localVoiceUrl))) {
  throw new Error('Local voice requires a loopback server and a bare Ollama origin on 127.0.0.1.');
}
const localVoiceProvider = localVoiceModel ? createOllamaProvider({ baseUrl: localVoiceUrl, model: localVoiceModel, timeoutMs: 28_000,
  fetchImpl: directLoopbackFetch }) : undefined;
const staff = loadStaffConfig({
  file: process.env.MEDICALL_STAFF_ACCOUNTS_FILE, clinicsFile: process.env.MEDICALL_STAFF_CLINICS_FILE, host, publicOrigin,
});
const auditPath = process.env.MEDICALL_STAFF_AUDIT_FILE;
if (auditPath && !staff) throw new Error('MEDICALL_STAFF_AUDIT_FILE requires the staff preview.');
const auditFile = auditPath ? openStaffAuditFile(auditPath, { publicRoot: DEFAULT_DIST }) : undefined;
if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });

const store = openStore(databasePath, { clinicWorkspaces: Boolean(staff) });
const staffAccess = staff && {
  auth: staff.auth,
  clinics: store.provisionClinics(staff.workspaceKeys.map((key) => [key, staff.clinicProfiles?.get(key)])),
};
const receptionist = ai ? createReceptionist({ ...ai, store }) : undefined;
const server = createApp({
  store, publicOrigin, receptionist, aiPreview: ai?.aiPreview, staffAccess, localSpeech, localVoiceProvider, trustedProxy,
  writeStaffAudit: auditFile?.write ?? ((event) => console.log(JSON.stringify(event))),
  staffAuditReady: auditFile?.ready,
});
server.listen(port, host, () => console.log(`medicall demo listening on ${host}:${port}`));
const stop = () => server.close(() => {
  try { store.close(); } finally { auditFile?.close(); }
});
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
