import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readSync, realpathSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const header = Buffer.from('{"event":"medicall.staff_audit_file","version":1}\n');
const fileLimit = 64 * 1024 * 1024;
const eventLimit = 300;
const appendFlags = constants.O_RDWR | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function requirePrivateFile(info) {
  if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o077) !== 0) {
    throw new Error('An audit file must be private and regular.');
  }
}

function existingFile(path) {
  try {
    const info = lstatSync(path);
    requirePrivateFile(info);
    return info;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function append(descriptor, entry) {
  if (writeSync(descriptor, entry) !== entry.length) throw new Error('Incomplete audit write.');
  fsyncSync(descriptor);
}

function requireHeader(descriptor, bytes) {
  const signature = Buffer.alloc(header.length);
  const tail = Buffer.alloc(1);
  if (bytes < header.length || readSync(descriptor, signature, 0, signature.length, 0) !== signature.length ||
    !signature.equals(header) || readSync(descriptor, tail, 0, 1, bytes - 1) !== 1 || tail[0] !== 10) {
    throw new Error('The audit file is not a complete Medicall log.');
  }
}

function within(root, path) {
  const trail = relative(root, path);
  return !trail || (trail !== '..' && !trail.startsWith(`..${sep}`) && !isAbsolute(trail));
}

function isServedPath(path, canonicalPath, publicRoot) {
  if (!publicRoot) return false;
  if (within(publicRoot, path)) return true;
  let servedRoot;
  try {
    servedRoot = realpathSync.native(publicRoot);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    servedRoot = resolve(realpathSync.native(dirname(publicRoot)), basename(publicRoot));
  }
  return within(servedRoot, canonicalPath);
}

export function openStaffAuditFile(path, { maxBytes = fileLimit, publicRoot } = {}) {
  if (process.platform === 'win32') throw new Error('Staff audit files require a POSIX filesystem. Leave file mode unset on native Windows.');
  let descriptor;
  let canonicalPath;
  let opened;
  let bytes;
  let failed = false;
  let publicDestination = false;
  function close() {
    if (descriptor === undefined) return;
    const handle = descriptor;
    descriptor = undefined;
    closeSync(handle);
  }
  try {
    if (!isAbsolute(path) || !Number.isSafeInteger(maxBytes) || maxBytes < header.length + eventLimit || maxBytes > fileLimit) {
      throw new Error('Invalid audit file configuration.');
    }
    canonicalPath = resolve(realpathSync.native(dirname(path)), basename(path));
    publicDestination = isServedPath(path, canonicalPath, publicRoot);
    if (publicDestination) throw new Error('Public audit file location.');
    const existing = existingFile(canonicalPath);
    descriptor = existing ? openSync(canonicalPath, appendFlags) : openSync(canonicalPath, appendFlags | constants.O_CREAT | constants.O_EXCL, 0o600);
    opened = fstatSync(descriptor);
    requirePrivateFile(opened);
    if (existing) {
      if (opened.dev !== existing.dev || opened.ino !== existing.ino || opened.size + eventLimit > maxBytes) throw new Error('Invalid audit file.');
      requireHeader(descriptor, opened.size);
      bytes = opened.size;
    } else {
      append(descriptor, header);
      bytes = header.length;
    }
  } catch {
    close();
    if (publicDestination) throw new Error('Staff audit file cannot be stored in the public assets directory.');
    throw new Error('Staff audit file could not be opened. Use a dedicated private file in an existing directory; archive a full or incomplete log before restarting.');
  }
  function ready() {
    if (descriptor === undefined || failed || bytes + eventLimit > maxBytes) return false;
    try {
      const current = existingFile(canonicalPath);
      if (current && current.dev === opened.dev && current.ino === opened.ino && current.size === bytes) return true;
    } catch {}
    failed = true;
    return false;
  }
  return {
    ready,
    close,
    write(event) {
      if (!ready()) throw new Error('Staff audit file is unavailable.');
      try {
        const entry = Buffer.from(`${JSON.stringify(event)}\n`);
        if (entry.length > eventLimit) throw new Error('Audit event exceeds its size limit.');
        append(descriptor, entry);
        bytes += entry.length;
      } catch {
        failed = true;
        throw new Error('Staff audit file is unavailable.');
      }
    },
  };
}
