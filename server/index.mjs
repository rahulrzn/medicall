import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openStore } from './data.mjs';
import { createApp } from './http.mjs';
import { createReceptionist } from './ai/receptionist.mjs';
import { loadReceptionistConfig } from './ai/config.mjs';
import { loadStaffConfig } from './auth/config.mjs';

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
const staff = loadStaffConfig({
  file: process.env.MEDICALL_STAFF_ACCOUNTS_FILE, clinicsFile: process.env.MEDICALL_STAFF_CLINICS_FILE, host, publicOrigin,
});
if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });

const store = openStore(databasePath, { clinicWorkspaces: Boolean(staff) });
const staffAccess = staff && {
  auth: staff.auth,
  clinics: store.provisionClinics(staff.workspaceKeys.map((key) => [key, staff.clinicProfiles?.get(key)])),
};
const receptionist = ai ? createReceptionist({ ...ai, store }) : undefined;
const server = createApp({
  store, publicOrigin, receptionist, aiPreview: ai?.aiPreview, staffAccess,
  writeStaffAudit: (event) => console.log(JSON.stringify(event)),
});
server.listen(port, host, () => console.log(`medicall demo listening on ${host}:${port}`));
const stop = () => server.close(() => store.close());
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
