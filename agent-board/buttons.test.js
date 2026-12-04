import test from 'node:test';
import assert from 'node:assert';
import { pastVisible, pastText, sessionTerminals, handoffTarget, handoffArgs, handoffError } from './buttons-state.js';

test('past group shows only when past rows exist, and keeps the count while hidden', () => {
  const m = (n) => ({ summary: { pastCount: n }, spaces: [] });
  assert.equal(pastVisible(m(0)), false);
  assert.equal(pastVisible(m(3)), true);
  assert.equal(pastText(m(3)), '3 from before /clear');
});

test('clear done asks every session terminal; none means nothing to do', () => {
  const model = { spaces: [{ sessions: [{ session: { terminal: 't1' } }] }, { sessions: [{ session: { terminal: 't2' } }, { session: { terminal: 't3' } }] }, { sessions: [] }] };
  assert.deepEqual(sessionTerminals(model), ['t1', 't2', 't3']);
  assert.deepEqual(sessionTerminals({ spaces: [] }), []);
});

test('handoff: the only session, else the focused session; no clear target gives null', () => {
  const s = (...t) => ({ spaces: [{ sessions: t.map((x) => ({ session: { terminal: x } })) }] });
  assert.equal(handoffTarget(s('t1'), null), 't1');
  assert.equal(handoffTarget(s('t1'), 't7'), 't1');
  assert.equal(handoffTarget(s('t1', 't2'), 't2'), 't2');
  assert.equal(handoffTarget(s('t1', 't2'), 't7'), null);
  assert.equal(handoffTarget(s('t1', 't2'), null), null);
  assert.equal(handoffTarget(s(), null), null);
  assert.equal(handoffTarget(s(null), null), null); // a session without a terminal address
});

test('handoff: hc send args and the error text of a failed send', () => {
  assert.deepEqual(handoffArgs('t4'), ['send', 't4', '/relay now']);
  // the real stderr of `herdr-core send ss3in44-none x` (exit 3)
  assert.equal(handoffError({ code: 3, stdout: '', stderr: '{"error":{"hint":"see `hc ls --all`","kind":"not_found","message":"no terminal \\"ss3in44-none\\""}}\n' }), 'no terminal "ss3in44-none"');
  assert.equal(handoffError({ code: 1, stdout: 'plain words', stderr: '' }), 'plain words');
  assert.equal(handoffError({ code: 2, stdout: '', stderr: '' }), 'hc send exit 2');
});
