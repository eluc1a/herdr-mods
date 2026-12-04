// Tests of detail.js (bead ss-3in.26), ported from the /board plugin tests (board.test.ts:194-210, 280-308, 358-447, 474-549).
// They prove the text, the order and the color keys of the detail lines. They prove nothing about clicks, layout or QuickJS.
import test from 'node:test';
import assert from 'node:assert';
import { detailRows, toggleOpen, kilo, LAST_CALLS, LONG_WORDS } from './detail.js';
import * as V from './view.js';

const HOUR = 3600000;
const NOW = 100000;
const row = (raw = {}, o = {}) => ({ id: 'a1', kind: 'done', colorKey: 'done', cache: null, raw, ...o });
const byKey = (lines) => Object.fromEntries(lines.map((l) => [l.key, l]));
const heads = (lines) => lines.map((l) => l.head);

test('1 model: the full id, plus the route as the data lane gives it; nothing without a model', () => {
  assert.equal(byKey(detailRows(row({ model: 'claude-sonnet-5-5' }), NOW)).model.value, 'claude-sonnet-5-5');
  assert.equal(byKey(detailRows(row({ model: 'haiku', route: 'jev haiku at 0.93' }), NOW)).model.value, 'haiku · jev haiku at 0.93');
  for (const route of ['jev: http 500', 'inherit', 'low']) assert.ok(byKey(detailRows(row({ model: 'm', route }), NOW)).model.value.endsWith(` · ${route}`));
  assert.equal(byKey(detailRows(row({ model: null }), NOW)).model, undefined);
  assert.equal(byKey(detailRows(row({ model: '' }), NOW)).model, undefined);
});

test('2 tokens: kilo format with the cached part; a dash when both are 0', () => {
  assert.equal(byKey(detailRows(row({ tokens: 1200, cached: 40000 }), NOW)).tokens.value, '1.2k + 40k cached');
  assert.equal(byKey(detailRows(row({ tokens: 0, cached: 0 }), NOW)).tokens.value, '—');
  assert.equal(byKey(detailRows(row({}), NOW)).tokens.value, '—');
  assert.equal(byKey(detailRows(row({ tokens: 0, cached: 500 }), NOW)).tokens.value, '0 + 500 cached');
});

test('3 kilo: the boundaries of /board', () => {
  assert.deepEqual([0, 999, 1000, 9999, 10000, 999499, 999500, 1500000].map(kilo), ['0', '999', '1.0k', '10.0k', '10k', '999k', '1.0M', '1.5M']);
});

test('4 tools: the count; a failed tool turns the line red but the row stays done', () => {
  const ok = byKey(detailRows(row({ tools: 4, fails: 0 }), NOW)).tools;
  assert.deepEqual([ok.value, ok.colorKey], ['4', 'foreground']);
  const bad = byKey(detailRows(row({ tools: 4, fails: 2 }, { kind: 'done' }), NOW)).tools;
  assert.deepEqual([bad.value, bad.colorKey], ['4  ✗2', 'ansi1']);
  assert.equal(byKey(detailRows(row({}), NOW)).tools.value, '0');
});

test('5 cache: the text of the row look; warning color only for an idle row near the limit or cold', () => {
  const c = (cache, kind, colorKey) => byKey(detailRows(row({}, { cache, kind, colorKey }), NOW)).cache;
  assert.deepEqual([c('warm', 'working', 'working').value, c('warm', 'working', 'working').colorKey], ['warm', 'foreground']);
  assert.deepEqual([c('▰▰▰▱▱ 3m left', 'idle', 'muted').value, c('▰▰▰▱▱ 3m left', 'idle', 'muted').colorKey], ['▰▰▰▱▱ 3m left', 'foreground']);
  assert.equal(c('▰▱▱▱▱ 1m left', 'idle', 'blocked').colorKey, 'blocked');
  assert.deepEqual([c('▱▱▱▱▱ cold', 'idle', 'blocked').value, c('▱▱▱▱▱ cold', 'idle', 'blocked').colorKey], ['▱▱▱▱▱ cold', 'blocked']);
  assert.equal(c(null, 'done', 'done'), undefined);
});

test('6 started: m:ss ago from the start; no line without a start', () => {
  assert.equal(byKey(detailRows(row({ start: NOW - 65000 }), NOW)).started.value, '1:05 ago');
  assert.equal(byKey(detailRows(row({ start: null }), NOW)).started, undefined);
  assert.equal(byKey(detailRows(row({}), NOW)).started, undefined);
});

test('7 report: none for 0 words, the count, long above the limit; none for a missing count and for the main row', () => {
  const rep = (w, o) => byKey(detailRows(row({ reportWords: w }, o), NOW)).report?.value;
  assert.equal(rep(0), 'none');
  assert.equal(rep(40), '40 words');
  assert.equal(rep(LONG_WORDS), '100 words');
  assert.equal(rep(120), '120 words · long');
  assert.equal(rep(null), undefined);
  assert.equal(rep(120, { id: 'main:t1' }), undefined);
});

test('8 last: 7 calls give 5, newest last; the first line has the head, the others none; ago on each; a failed call is red with the mark', () => {
  const last = Array.from({ length: 7 }, (_, i) => ({ label: `Read: f${i}`, start: NOW - (7 - i) * 1000, end: NOW - (7 - i) * 1000 + 100, isError: i === 6 }));
  const lines = detailRows(row({ last }), NOW).filter((l) => l.key.startsWith('last-'));
  assert.equal(lines.length, LAST_CALLS);
  assert.deepEqual(lines.map((l) => l.value), ['Read: f2', 'Read: f3', 'Read: f4', 'Read: f5', 'Read: f6  ✗']);
  assert.deepEqual(heads(lines), ['last', '', '', '', '']);
  assert.deepEqual(lines.map((l) => l.tail), ['0:05 ago', '0:04 ago', '0:03 ago', '0:02 ago', '0:01 ago']);
  assert.deepEqual(lines.map((l) => l.colorKey), ['foreground', 'foreground', 'foreground', 'foreground', 'ansi1']);
  assert.equal(new Set(detailRows(row({ last }), NOW).map((l) => l.key)).size, detailRows(row({ last }), NOW).length, 'keys are unique');
  assert.equal(detailRows(row({ last: [] }), NOW).filter((l) => l.key.startsWith('last-')).length, 0);
  assert.equal(detailRows(row({ last: [{ label: 'Bash', start: null, end: null, isError: false }] }), NOW).find((l) => l.key === 'last-0').tail, '');
});

test('9 order and shape: model, tokens, tools, cache, started, report, last; every line has the five fields; the head is the 8 character column', () => {
  const lines = detailRows(row({ model: 'm', tokens: 1, start: 0, reportWords: 3, last: [{ label: 'x', start: 0, end: 1, isError: false }] }, { cache: 'warm', kind: 'working' }), NOW);
  assert.deepEqual(lines.map((l) => l.key), ['model', 'tokens', 'tools', 'cache', 'started', 'report', 'last-0']);
  for (const l of lines) {
    assert.deepEqual(Object.keys(l).sort(), ['colorKey', 'head', 'key', 'tail', 'value']);
    assert.ok(l.head.length <= 8);
  }
});

test('10 the main row: the same detail from the session fields, no report', () => {
  const main = row({ model: 'claude-opus-5-5', tokens: 2000, cached: 8000, tools: 3, fails: 0, route: null, last: [{ label: 'Bash: ls', start: NOW - 2000, end: NOW - 1000, isError: false }] },
    { id: 'main:t1', kind: 'idle', colorKey: 'muted', cache: '▰▰▰▰▱ 50m left' });
  const k = byKey(detailRows(main, NOW));
  assert.equal(k.model.value, 'claude-opus-5-5');
  assert.equal(k.tokens.value, '2.0k + 8.0k cached');
  assert.equal(k.cache.value, '▰▰▰▰▱ 50m left');
  assert.equal(k.report, undefined);
  assert.equal(k['last-0'].tail, '0:02 ago');
});

test('11 toggleOpen: adds a missing id, removes a present one, never changes the list it got', () => {
  const list = ['a'];
  assert.deepEqual(toggleOpen(list, 'b'), ['a', 'b']);
  assert.deepEqual(toggleOpen(list, 'a'), []);
  assert.deepEqual(list, ['a']);
  assert.deepEqual(toggleOpen([], 'x'), ['x']);
});

// The contract with view.js: a Row that buildBoard makes has the fields detailRows reads.
test('12 contract: rows of the real buildBoard give the lines (idle cache text, route, failed tool, report words)', () => {
  const mainData = { sessionId: 's', name: '', model: 'claude-opus-5-5', status: 'idle', ttlMs: HOUR, lastApiAt: NOW - 20 * 60000, branch: null, cwd: '/w', tokens: 100, cached: 2000, toolCount: 2, failCount: 0, current: null, last: [], startedAt: null };
  const agent = { id: 'a1', sessionId: 's', parentId: null, depth: 0, orphan: false, name: 'a1', description: 'Lane 1: x', status: 'done', endReason: null, model: 'haiku', modelId: 'claude-haiku-5', isStar: true, route: 'jev haiku at 0.93',
    tokens: 1200, cached: 40000, ttlMs: HOUR, lastApiAt: NOW - 1000, toolCount: 4, failCount: 1, current: null, last: [{ label: 'Bash: false', at: NOW - 5000, end: NOW - 4000, isError: true }], startedAt: NOW - 65000, endedAt: NOW - 1000,
    lastActivityAt: NOW - 1000, sentToMain: false, branch: null, worktree: false, past: false, reportWords: 120 };
  const data = { sessions: [{ agent: { address: 't1', pane: 'p', space_name: 'sp', tab_name: 'tb', status: 'idle', app: 'claude-code', title: 't', seq: 1 }, model: { key: 't1', terminal: 't1', sessionId: 's', main: mainData, agents: [agent] }, seenAt: NOW - 1000 }], others: [] };
  const board = V.buildBoard(data, { hideDone: false, cleared: [], hidePast: false, open: [] }, NOW);
  const b = board.spaces[0].sessions[0];
  const sub = byKey(detailRows(b.cards[0].rows[0], NOW));
  assert.equal(sub.model.value, 'claude-haiku-5 · jev haiku at 0.93');
  assert.equal(sub.tokens.value, '1.2k + 40k cached');
  assert.deepEqual([sub.tools.value, sub.tools.colorKey], ['4  ✗1', 'ansi1']);
  assert.equal(sub.started.value, '1:05 ago');
  assert.equal(sub.report.value, '120 words · long');
  assert.equal(sub['last-0'].value, 'Bash: false  ✗');
  const main = byKey(detailRows(b.main, NOW));
  assert.match(main.cache.value, /^[▰▱]{5} \d+m left$/);
  assert.equal(main.report, undefined);
});

// ss-3in.22: logic.js join -> view.js board -> detail.js text. Pure helpers only; no QuickJS, no layout.
test('route: the starred row shows the model with * and the reason; the plain row shows neither; the footer needs a starred row', async () => {
  const { joinRoutes } = await import('./logic.js');
  const base = { status: 'running', model: 'haiku', modelId: 'claude-haiku-4', tokens: 1, cached: 0, toolCount: 0, failCount: 0, last: [], startedAt: 0, lastActivityAt: 0, parentId: null, depth: 0 };
  const agents = joinRoutes([{ ...base, id: 'a1', toolUseId: 'tu_a', description: 'one' }, { ...base, id: 'a2', toolUseId: 'tu_b', description: 'two' }],
    JSON.stringify({ v: 1, toolUseId: 'tu_a', star: true, reason: 'jev haiku at 0.93' }));
  const mk = (list) => V.buildBoard({ sessions: [{ agent: { address: 't', space_name: 's', status: 'working' }, model: { key: 't', terminal: 't', sessionId: 'x', main: { model: 'opus' }, agents: list } }], others: [] }, {}, 1000);
  const b = mk(agents);
  const rows = b.spaces[0].sessions[0].cards.flatMap((c) => c.rows);
  const [r1, r2] = ['a1', 'a2'].map((id) => rows.find((r) => r.id === id));
  assert.ok(r1.model.endsWith('*') && !r2.model.endsWith('*'));
  assert.equal(byKey(detailRows(r1, 1000)).model.value, 'claude-haiku-4 · jev haiku at 0.93');
  assert.equal(byKey(detailRows(r2, 1000)).model.value, 'claude-haiku-4');
  assert.equal(b.summary.footers.star, true);
  assert.equal(mk(agents.map((a) => ({ ...a, isStar: false, route: null }))).summary.footers.star, false);
});
