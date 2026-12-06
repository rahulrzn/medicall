import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

function validToken(value) {
  return typeof value === 'string' && value.length === 64 && /^[a-f0-9]+$/u.test(value);
}

function rateKey(address) {
  if (typeof address !== 'string' || address.length > 45 || address.includes('%')) return null;
  const family = isIP(address);
  if (family === 4) return address;
  if (family !== 6) return null;

  const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const [head, tail] = normalized.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const words = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  if (words[5] === 'ffff' && words.slice(0, 5).every((word) => word === '0')) {
    return words.slice(6).flatMap((word) => {
      const value = Number.parseInt(word, 16);
      return [value >> 8, value & 255];
    }).join('.');
  }
  return `${words.slice(0, 4).join(':')}::`;
}

export function loadTrustedProxy({ token, host, publicOrigin }) {
  if (token === undefined || token === '') return undefined;
  if (!validToken(token) || !['127.0.0.1', '::1'].includes(host) || !publicOrigin?.startsWith('https://') || URL.parse(publicOrigin)?.origin !== publicOrigin) {
    throw new Error('MEDICALL_TRUSTED_PROXY_TOKEN requires a 64-character lowercase hex secret, a literal loopback HOST, and an exact HTTPS PUBLIC_ORIGIN.');
  }
  const expected = Buffer.from(token, 'hex');
  return (request) => {
    if (request.socket.remoteAddress !== host || request.socket.localAddress !== host) return null;
    const credentials = request.headersDistinct['x-medicall-proxy-token'];
    const addresses = request.headersDistinct['x-medicall-client-ip'];
    if (credentials?.length !== 1 || addresses?.length !== 1 || !validToken(credentials[0]) ||
      !timingSafeEqual(expected, Buffer.from(credentials[0], 'hex'))) return null;
    return rateKey(addresses[0]);
  };
}
