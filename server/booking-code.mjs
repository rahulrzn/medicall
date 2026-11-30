import { createHash } from 'node:crypto';

const bookingPrefix = 'demo-booking-';
export const changeReceiptPrefix = 'demo-change-';
export const bookingCodePattern = /^[a-f0-9]{32}$/iu;

export function bookingReceiptKey(code) {
  return `${bookingPrefix}${createHash('sha256').update(code.toLowerCase()).digest('hex')}`;
}

export function reservedBookingRequestId(value) {
  return typeof value === 'string' && (value.startsWith(bookingPrefix) || value.startsWith(changeReceiptPrefix));
}
