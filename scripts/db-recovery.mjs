import { linkSync, lstatSync, mkdtempSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import * as sqlite from 'node:sqlite';

const Database = sqlite.Database ?? sqlite.DatabaseSync;
const sidecars = ['-wal', '-shm', '-journal'];
const receiptTable = 'request_receipts';
const scopedTables = ['appointments', 'callbacks', 'calls', receiptTable];
const tables = ['sessions', 'doctor_slots', ...scopedTables];
const versions = ['1', '2', '3'];
const versionOption = `[--version ${versions.join('|')}]`;
const usage = [
  `Usage: node scripts/db-recovery.mjs backup <database> <new-backup> ${versionOption}`,
  `       node scripts/db-recovery.mjs check <database> ${versionOption}`,
  `       node scripts/db-recovery.mjs restore <backup> <new-database> ${versionOption}`,
  'The default expected schema version is 2.',
].join('\n');

class RecoveryError extends Error {}

function parse(args) {
  const [operation, ...rest] = args;
  const pathCount = operation === 'check' ? 1 : 2;
  const paths = rest.slice(0, pathCount);
  const [flag, value] = rest.slice(pathCount);
  if (!['backup', 'check', 'restore'].includes(operation) || paths.length !== pathCount ||
      paths.some((path) => !path || path === ':memory:' || path.startsWith('--')) ||
      (rest.length !== pathCount && !(rest.length === pathCount + 2 && flag === '--version' && versions.includes(value)))) {
    throw new RecoveryError(usage);
  }
  const [source, destination] = paths.map((path) => resolve(path));
  if ([source, destination].some((path) => path && /-(?:wal|shm|journal)$/iu.test(basename(path)))) {
    throw new RecoveryError('Use database files, not SQLite sidecar paths.');
  }
  return { operation, source, destination, version: Number(value ?? 2) };
}

function requireNewPath(destination) {
  const exists = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  if (exists(destination)) throw new RecoveryError('Destination already exists; choose a new file.');
  if (sidecars.some((suffix) => exists(destination + suffix))) {
    throw new RecoveryError('A destination SQLite sidecar already exists; choose a different name.');
  }
}

function findColumn(db, table, column) {
  return db.prepare(`PRAGMA table_xinfo(${table})`).all().find(({ name }) => name.toLowerCase() === column);
}

function checkWorkspaceScope(db, version) {
  const kind = findColumn(db, 'sessions', 'kind');
  if (version < 3) {
    if (kind) throw new RecoveryError(`Invalid Medicall v${version} schema: unexpected sessions.kind column.`);
    return;
  }
  if (!kind || kind.hidden !== 0 || kind.type.toUpperCase() !== 'TEXT' || kind.notnull !== 1 || kind.dflt_value !== `'demo'`) {
    throw new RecoveryError('Invalid Medicall v3 schema: sessions.kind must be required text defaulting to demo.');
  }
  if (db.prepare(`SELECT 1 FROM sessions WHERE typeof(kind) <> 'text' OR kind COLLATE BINARY NOT IN ('demo', 'clinic') LIMIT 1`).get()) {
    throw new RecoveryError('Invalid Medicall v3 workspace scope: sessions.kind must be demo or clinic.');
  }
  for (const table of scopedTables) {
    const owner = findColumn(db, table, 'session');
    const keys = db.prepare(`PRAGMA foreign_key_list(${table})`).all();
    const referencesWorkspace = keys.some((key) => key.table.toLowerCase() === 'sessions' &&
      key.from.toLowerCase() === 'session' && key.to?.toLowerCase() === 'id');
    if (owner?.notnull !== 1 || !referencesWorkspace) {
      throw new RecoveryError(`Invalid Medicall v3 schema: ${table} must reference its workspace in sessions.`);
    }
  }
}

function check(db, version) {
  db.exec('BEGIN');
  try {
    const found = db.prepare('PRAGMA user_version').get().user_version;
    if (found !== version) throw new RecoveryError(`Expected schema version ${version}; found ${found}.`);
    const names = new Set(db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'`).all().map(({ name }) => name));
    for (const table of tables) {
      if (version === 1 && table === receiptTable) continue;
      if (!names.has(table)) throw new RecoveryError(`Invalid Medicall schema: missing ${table}.`);
    }
    if (version === 1 && names.has(receiptTable)) {
      throw new RecoveryError('Invalid Medicall v1 schema: unexpected request_receipts table.');
    }
    checkWorkspaceScope(db, version);
    if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') {
      throw new RecoveryError('SQLite integrity check failed.');
    }
    if (db.prepare('PRAGMA foreign_key_check').get()) throw new RecoveryError('SQLite foreign key check failed.');
  } finally {
    db.exec('ROLLBACK');
  }
}

async function withReadOnly(file, action, failure) {
  let db;
  try {
    db = new Database(file, { readOnly: true, timeout: 2000 });
    return await action(db);
  } catch (error) {
    if (error instanceof RecoveryError) throw error;
    throw new RecoveryError(failure);
  } finally {
    db?.close();
  }
}

async function copy(source, destination, version) {
  const staging = mkdtempSync(join(dirname(destination), '.medicall-recovery-'));
  const stagedFile = join(staging, 'snapshot.sqlite');
  try {
    writeFileSync(stagedFile, '', { flag: 'wx', mode: 0o600 });
    await withReadOnly(source, async (db) => {
      check(db, version);
      await sqlite.backup(db, stagedFile);
    }, 'Could not read or back up the SQLite source. Check access, disk space, and database availability.');
    await withReadOnly(stagedFile, (db) => check(db, version), 'Could not check the staged SQLite copy.');
    requireNewPath(destination);
    try {
      linkSync(stagedFile, destination);
    } catch (error) {
      if (error.code === 'EEXIST') throw new RecoveryError('Destination already exists; choose a new file.');
      throw new RecoveryError('Could not publish the copy. The destination must support hard links and be writable.');
    }
  } finally {
    for (const suffix of ['', ...sidecars]) rmSync(stagedFile + suffix, { force: true });
    rmdirSync(staging);
  }
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') return console.log(usage);
  const { operation, source, destination, version } = parse(args);
  if (!statSync(source, { throwIfNoEntry: false })?.isFile()) {
    throw new RecoveryError('Source must be an existing file.');
  }
  if (destination) {
    requireNewPath(destination);
    await copy(source, destination, version);
  } else {
    await withReadOnly(source, (db) => check(db, version), 'Could not read or check the SQLite database.');
  }
  console.log(JSON.stringify({ operation, version, integrity: 'ok' }));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof RecoveryError ? error.message : 'Recovery failed. Check file access, destination directory, and free space.');
  process.exitCode = 1;
}
