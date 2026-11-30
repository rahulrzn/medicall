import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { openStore } from './data.mjs';
import { createApp } from './http.mjs';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8080);
const databasePath = process.env.DB_PATH === ':memory:' ? ':memory:' : resolve(process.env.DB_PATH || 'data/medicall.sqlite');
const publicOrigin = process.env.PUBLIC_ORIGIN || undefined;

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Set PORT to a valid port number.');
if (publicOrigin && (!publicOrigin.startsWith('https://') || new URL(publicOrigin).origin !== publicOrigin)) {
  throw new Error('Set PUBLIC_ORIGIN to the exact HTTPS origin, without a trailing slash.');
}
if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true });

const store = openStore(databasePath);
const server = createApp({ store, publicOrigin });
server.listen(port, host, () => console.log(`medicall demo listening on ${host}:${port}`));
const stop = () => server.close(() => store.close());
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
