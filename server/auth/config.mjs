import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createStaffAuth } from './staff.mjs';
import { buildClinicDirectory } from '../clinic-directory.mjs';

const maxAccountFileBytes = 64 * 1024;
const maxClinicFileBytes = 512 * 1024;
const accountFields = ['username', 'role', 'workspaceKey', 'passwordHash'];

function readJsonFile(file, maximum) {
  if (!isAbsolute(file)) throw new Error();
  const stats = statSync(file);
  if (!stats.isFile() || stats.size < 1 || stats.size > maximum) throw new Error();
  const bytes = readFileSync(file);
  if (bytes.length > maximum) throw new Error();
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function loadClinicProfiles(file, workspaceKeys) {
  try {
    const entries = readJsonFile(file, maxClinicFileBytes);
    if (!entries || typeof entries !== 'object' || Array.isArray(entries) ||
        Object.keys(entries).length !== workspaceKeys.length || !workspaceKeys.every((key) => Object.hasOwn(entries, key))) throw new Error();
    const profiles = new Map(workspaceKeys.map((key) => [key, entries[key]]));
    for (const [key, profile] of profiles) buildClinicDirectory(key, profile);
    return profiles;
  } catch {
    throw new Error('Invalid staff clinic directory file.');
  }
}

export function loadStaffConfig({ file, clinicsFile, host, publicOrigin }) {
  if (!file && clinicsFile) throw new Error('The staff clinic directory file requires staff accounts.');
  if (!file) return undefined;
  if (!['127.0.0.1', '::1'].includes(host) || !publicOrigin?.startsWith('https://') || URL.parse(publicOrigin)?.origin !== publicOrigin) {
    throw new Error('Staff preview requires loopback and an exact HTTPS origin.');
  }
  let auth;
  let workspaceKeys;
  try {
    const accounts = readJsonFile(file, maxAccountFileBytes);
    if (!Array.isArray(accounts) || !accounts.length || !accounts.every((account) =>
      account && !Array.isArray(account) && Object.keys(account).length === accountFields.length &&
      accountFields.every((field) => Object.hasOwn(account, field)))) throw new Error();
    auth = createStaffAuth({ accounts });
    workspaceKeys = [...new Set(accounts.map(({ workspaceKey }) => workspaceKey))];
  } catch {
    throw new Error('Invalid staff preview account file.');
  }
  return { auth, workspaceKeys, ...(clinicsFile && { clinicProfiles: loadClinicProfiles(clinicsFile, workspaceKeys) }) };
}
