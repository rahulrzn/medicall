import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStaffAudit } from '../server/auth/audit.mjs';

test('unauthenticated audit noise is bounded without suppressing verified staff activity', () => {
  const events = [];
  let time = Date.parse('2026-11-30T03:00:00Z');
  const audit = createStaffAudit((event) => events.push(event), () => time);
  const staff = { username: 'desk', role: 'staff', workspaceKey: 'sample' };
  for (let attempt = 0; attempt < 150; attempt += 1) audit('auth.sign_in', 401);
  assert.equal(events.filter(({ event }) => event === 'medicall.staff_activity').length, 100);
  assert.deepEqual(events.at(-1), {
    event: 'medicall.staff_activity_limited', timestamp: '2026-11-30T03:00:00.000Z', category: 'unverified',
  });
  assert.equal(events.length, 101);
  audit('auth.sign_in', 200, staff);
  const firstTag = events.at(-1).actorTag;
  assert.match(firstTag, /^[a-f0-9]{24}$/u);
  time += 60_000;
  audit('auth.sign_in', 401);
  assert.equal(events.at(-1).status, 401);
  const restarted = createStaffAudit((event) => events.push(event), () => time);
  restarted('auth.sign_in', 200, staff);
  assert.notEqual(events.at(-1).actorTag, firstTag);
});
