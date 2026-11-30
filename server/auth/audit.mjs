import { createHmac, randomBytes } from 'node:crypto';

const minuteMs = 60_000;
const limits = { unverified: 100, authenticated: 1200 };

function outcome(status) {
  if (status === 499) return 'aborted';
  if (status >= 500) return 'error';
  if (status === 401 || status === 403) return 'denied';
  if (status === 429) return 'throttled';
  return status >= 400 ? 'rejected' : 'success';
}

export function createStaffAudit(write, now = Date.now) {
  const key = randomBytes(32);
  let window;
  let count;
  let warned = false;
  const tag = (domain, ...parts) => createHmac('sha256', key).update([domain, ...parts].join('\0')).digest('hex').slice(0, 24);

  return (action, status, staff) => {
    try {
      const time = now();
      const minute = Math.floor(time / minuteMs);
      if (window !== minute) {
        window = minute;
        count = { unverified: 0, authenticated: 0 };
      }
      const category = staff ? 'authenticated' : 'unverified';
      if (count[category] > limits[category]) return;
      const timestamp = new Date(time).toISOString();
      if (count[category]++ === limits[category]) {
        write({ event: 'medicall.staff_activity_limited', timestamp, category });
        return;
      }
      write({
        event: 'medicall.staff_activity', timestamp, action, outcome: outcome(status), status,
        ...(staff && {
          role: staff.role,
          actorTag: tag('actor', staff.workspaceKey, staff.username),
          clinicTag: tag('clinic', staff.workspaceKey),
        }),
      });
    } catch {
      if (warned) return;
      warned = true;
      console.warn('Medicall staff activity logging failed.');
    }
  };
}
