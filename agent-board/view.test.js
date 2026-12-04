import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as L from './logic.js';
import * as V from './view.js';

const MIN = 60000;
const HOUR = 3600000;

// ---- builders: data lane shapes (logic.js buildSessionModel) and Herdr AgentInfo ----
const agentRow = (id, o = {}) => {
  const r = {
    id, sessionId: 'sid', parentId: null, toolUseId: null, depth: 0, orphan: false,
    name: id, description: id, kind: 'general-purpose', lane: null,
    status: 'running', endReason: null, model: 'sonnet', modelId: 'claude-sonnet-5-5', effort: null, isStar: false, route: null,
    tokens: 0, cached: 0, ttlTier: '1h', ttlMs: HOUR, ttlGuess: false, lastApiAt: null, toolCount: 0, failCount: 0,
    current: null, last: [], reportWords: null, startedAt: 0, endedAt: null, lastActivityAt: 0,
    sentToMain: false, branch: null, cwd: '', worktree: false, past: false, ...o,
  };
  // The stub pairs the turn fields as a single-turn agent does: running = the turn started at startedAt, else it ran until its end.
  const run = r.status === 'running';
  return { turnStartedAt: run ? r.startedAt : null, turnMs: run ? 0 : Math.max(0, (r.endedAt ?? r.lastActivityAt) - r.startedAt), ...r };
};
const mainRowData = (o = {}) => ({
  sessionId: 'sid', name: '', model: 'claude-opus-5-5', status: 'busy', ttlTier: '1h', ttlMs: HOUR, ttlGuess: false,
  lastApiAt: null, branch: null, cwd: '/w', tokens: 0, cached: 0, toolCount: 0, failCount: 0, current: null, last: [], startedAt: null, ...o,
});
const herdr = (address, o = {}) => ({
  address, pane: `p-${address}`, space: 'sp', space_name: 'alpha', tab: 'tb', tab_index: 0, tab_name: 'tab', status: 'idle',
  app: 'claude-code', program: {}, title: 'title', seq: 1, focused: false, ...o,
});
// A raw session: the agent, the data lane model, the time the Herdr status last changed.
const sess = (address, agents = [], o = {}) => ({
  agent: herdr(address, o.agent),
  model: o.model === null ? null : { key: address, terminal: address, sessionId: `sid-${address}`, main: mainRowData(o.main), agents },
  seenAt: o.seenAt ?? null,
});
const call = (label, at, end = null, isError = false) => ({ id: `c${at}`, label, at, end, isError });
const board = (sessions, view = {}, now = 0, others = []) => V.buildBoard({ sessions, others }, view, now);
const blocks = (b) => b.spaces.flatMap((s) => s.sessions);
const cardsOf = (b) => blocks(b).flatMap((x) => x.cards);
const rowsOf = (b) => cardsOf(b).flatMap((c) => c.rows);
const ids = (rows) => rows.map((r) => r.id);
const one = (agents, view, now, o) => board([sess('t1', agents, o)], view, now);
// The adapted record that look() reads.
const rec = (o = {}) => ({ id: 'x', description: 'x', name: null, status: 'running', endReason: null, model: null, isStar: false, tools: 0, fails: 0,
  tool: null, last: [], start: 0, end: null, ms: 0, since: 0, lastEventAt: 0, cacheTtlMs: HOUR, isDone: false, ...o });

// ---- 1. sessions ----

test('1 sessions: 3 blocks in 2 spaces, two share a cwd, one has no agents, nothing is shared', () => {
  const s1 = sess('t1', [agentRow('a1', { description: 'one' }), agentRow('a2', { description: 'two' })], { agent: { status: 'working', seq: 5 }, main: { cwd: '/repo' } });
  const s2 = sess('t2', [agentRow('b1', { description: 'three' })], { agent: { status: 'idle', seq: 4 }, main: { cwd: '/repo' } });
  const s3 = sess('t3', [], { agent: { space_name: 'beta', status: 'idle', seq: 9 } });
  const b = board([s3, s2, s1], {}, 1000);
  assert.deepStrictEqual(b.spaces.map((s) => s.space), ['alpha', 'beta']);
  assert.deepStrictEqual(blocks(b).map((x) => x.session.terminal), ['t1', 't2', 't3']);
  const [x1, x2, x3] = blocks(b);
  assert.deepStrictEqual(ids(x1.cards.flatMap((c) => c.rows)), ['a1', 'a2']);
  assert.deepStrictEqual(ids(x2.cards.flatMap((c) => c.rows)), ['b1']);
  assert.deepStrictEqual(x3.cards, []);
  assert.strictEqual(x3.main.name, 'main');
  assert.strictEqual(new Set(blocks(b).map((x) => x.main.id)).size, 3);
});

test('1 sessions: sorted blocked, working, done, idle, then seq; space order follows the first session', () => {
  const mk = (t, status, seq, space) => sess(t, [], { agent: { status, seq, space_name: space } });
  const b = board([mk('i', 'idle', 9, 'a'), mk('d', 'done', 1, 'b'), mk('w', 'working', 2, 'c'), mk('x', 'blocked', 0, 'd'), mk('w2', 'working', 5, 'c')], {}, 0);
  assert.deepStrictEqual(b.spaces.map((s) => s.space), ['d', 'c', 'b', 'a']);
  assert.deepStrictEqual(b.spaces[1].sessions.map((x) => x.session.terminal), ['w2', 'w']);
});

test('1 sessions: other Herdr agents pass through unchanged, inside their space', () => {
  const codex = { address: 'c1', app: 'codex', space_name: 'beta', tab_name: 'x', status: 'working', seq: 7, title: 'hello' };
  const b = board([sess('t1', [], { agent: { space_name: 'alpha' } })], {}, 0, [codex]);
  assert.deepStrictEqual(b.spaces.map((s) => s.space), ['beta', 'alpha']);
  assert.strictEqual(b.spaces[0].others[0], codex);
  assert.deepStrictEqual(b.spaces[0].sessions, []);
  assert.deepStrictEqual(b.spaces[1].others, []);
});

test('1 sessions: a terminal with no linked session file still gets a main row and a note', () => {
  const b = board([sess('t1', [], { model: null, agent: { status: 'working' }, seenAt: 0 })], {}, 5000);
  const x = blocks(b)[0];
  assert.deepStrictEqual(x.notes, ['no session file linked to this terminal']);
  assert.strictEqual(x.main.kind, 'working');
  assert.deepStrictEqual(x.cards, []);
  assert.deepStrictEqual(blocks(board([sess('t2', [])]))[0].notes, []);
});

// ---- 2. summary ----

test('2 summary: working, idle, failed, done over all sessions, zero counts left out', () => {
  const s1 = sess('t1', [agentRow('a1'), agentRow('a2', { status: 'idle' }), agentRow('a3', { status: 'failed', endReason: 'task-notification failed' })]);
  const s2 = sess('t2', [agentRow('b1', { status: 'done' }), agentRow('b2', { status: 'killed', endReason: 'owner gone' }), agentRow('b3')]);
  const b = board([s1, s2], {}, 1000);
  assert.deepStrictEqual(b.summary.counts, [{ kind: 'working', n: 2 }, { kind: 'idle', n: 1 }, { kind: 'failed', n: 2 }, { kind: 'done', n: 1 }]);
  assert.strictEqual(b.summary.isEmpty, false);
  assert.deepStrictEqual(one([agentRow('a1', { status: 'done' })]).summary.counts, [{ kind: 'done', n: 1 }]);
});

test('2 summary: no agent rows is empty, a main row is not an agent', () => {
  const b = board([sess('t1', []), sess('t2', [], { agent: { status: 'working' } })], {}, 0);
  assert.deepStrictEqual(b.summary.counts, []);
  assert.strictEqual(b.summary.isEmpty, true);
  assert.strictEqual(board([]).summary.isEmpty, true);
});

test('2 summary: rows hidden only by Hide done still count; pastCount counts before Hide past', () => {
  const agents = [agentRow('a1', { status: 'done' }), agentRow('a2', { past: true, status: 'done' }), agentRow('a3', { past: true, status: 'idle' }), agentRow('a4')];
  const hidden = one(agents, { hideDone: true });
  assert.deepStrictEqual(ids(rowsOf(hidden)), ['a3', 'a4']);
  assert.deepStrictEqual(hidden.summary.counts, [{ kind: 'working', n: 1 }, { kind: 'idle', n: 1 }, { kind: 'done', n: 2 }]);
  assert.strictEqual(hidden.summary.pastCount, 2);
  const noPast = one(agents, { hidePast: true });
  assert.deepStrictEqual(ids(rowsOf(noPast)), ['a1', 'a4']);
  assert.strictEqual(noPast.summary.pastCount, 2);
  assert.deepStrictEqual(noPast.summary.counts, [{ kind: 'working', n: 1 }, { kind: 'done', n: 1 }]);
});

// ---- 3. main row and short() ----

test('3 short: version forms, an alias, a dated id, unknown ids', () => {
  assert.strictEqual(V.short('claude-sonnet-5-5'), 'sonnet 5.5');
  assert.strictEqual(V.short('claude-opus-5-5'), 'opus 5.5');
  assert.strictEqual(V.short('claude-sonnet-4-20250514'), 'sonnet 4');
  assert.strictEqual(V.short('claude-opus-4-1-20250805'), 'opus 4.1');
  assert.strictEqual(V.short('claude-haiku-4-5'), 'haiku 4.5');
  assert.strictEqual(V.short('haiku'), 'haiku');
  assert.strictEqual(V.short('claude-fable-1'), 'fable 1');
  assert.strictEqual(V.short('claude-weird-9'), 'weird-9');
  assert.strictEqual(V.short(null), '');
  assert.strictEqual(V.short(undefined), '');
});

test('3 main row: glyph, name, short model, time of the working turn, cache note when idle', () => {
  const working = blocks(board([sess('t1', [], { agent: { status: 'working' }, seenAt: 5000, main: { current: call('Bash: ls', 6000), last: [call('Bash: ls', 6000)] } })], {}, 65000))[0].main;
  assert.deepStrictEqual([working.name, working.kind, working.glyph, working.colorKey, working.model, working.right], ['main', 'working', '●', 'working', 'opus 5.5', '1:00']);
  assert.deepStrictEqual(working.note, { text: 'Bash: ls', wait: '0:59', colorKey: 'muted' });
  const idle = blocks(board([sess('t1', [], { agent: { status: 'idle' }, main: { lastApiAt: 0 } })], {}, 10 * MIN))[0].main;
  assert.deepStrictEqual([idle.kind, idle.glyph, idle.note.text], ['idle', '○', 'idle · cache 50m left']);
  assert.strictEqual(idle.id, 'main:t1');
});

test('3 main row: Herdr done is a done look, blocked keeps its own glyph and color, main uses its own cache TTL', () => {
  const m = (status, main) => blocks(board([sess('t1', [], { agent: { status }, main })], {}, 30 * MIN))[0].main;
  assert.deepStrictEqual([m('done').kind, m('done').glyph, m('done').colorKey], ['done', '✓', 'done']);
  assert.deepStrictEqual([m('blocked').kind, m('blocked').glyph, m('blocked').colorKey, m('blocked').right], ['other', '!', 'blocked', 'blocked']);
  assert.strictEqual(m('idle', { lastApiAt: 0, ttlMs: 5 * MIN }).note.text, 'idle · cache cold');
  assert.strictEqual(m('idle', { lastApiAt: 0 }).note.text, 'idle · cache 30m left');
});

// ---- 4. row state look ----

test('4 look: working, idle (two ways), done, failed (three ways), other (two)', () => {
  const k = (status, o) => { const l = V.look(status, rec(o), 90000); return [l.kind, l.glyph, l.colorKey, l.right]; };
  assert.deepStrictEqual(k('running', { ms: 5000, since: 60000 }), ['working', '●', 'working', '0:35']);
  assert.deepStrictEqual(k('idle', { ms: 65000 }), ['idle', '○', 'muted', '1:05']);
  assert.deepStrictEqual(k('running', { isDone: true, ms: 65000 }), ['idle', '○', 'muted', '1:05']);
  assert.deepStrictEqual(k('completed', { ms: 45000 }), ['done', '✓', 'done', '0:45']);
  assert.deepStrictEqual(k('failed', {}), ['failed', '✗', 'ansi1', 'failed']);
  assert.deepStrictEqual(k('killed', { endReason: 'stopped' }), ['failed', '✗', 'ansi1', 'stopped']);
  assert.deepStrictEqual(k('completed', { endReason: 'error' }), ['failed', '✗', 'ansi1', 'error']);
  assert.deepStrictEqual(k('completed', { endReason: 'aborted', ms: 9000 }), ['failed', '✗', 'ansi1', 'aborted']);
  assert.deepStrictEqual(k('completed', { endReason: 'answer', ms: 9000 }), ['done', '✓', 'done', '0:09']);
  assert.deepStrictEqual(k('pending', {}), ['other', '·', 'muted', 'pending']);
  assert.deepStrictEqual(k('waiting', {}), ['other', '·', 'muted', 'waiting']);
});

test('4 look: a bad end reason on a live agent does not make it failed', () => {
  assert.strictEqual(V.look('idle', rec({ endReason: 'error' }), 0).kind, 'idle');
  assert.strictEqual(V.look('running', rec({ endReason: 'error' }), 0).kind, 'working');
});

test('4 look: a failed tool call adds a count but a completed agent stays done', () => {
  const b = one([agentRow('a1', { status: 'done', failCount: 2, toolCount: 5, last: [call('Bash: false', 1, 2, true)], startedAt: 0, endedAt: 45000 })], {}, 90000);
  const r = rowsOf(b)[0];
  assert.deepStrictEqual([r.kind, r.glyph, r.right, r.raw.fails, r.raw.tools], ['done', '✓', '0:45', 2, 5]);
  assert.strictEqual(b.summary.counts[0].kind, 'done');
});

test('4 look: the time runs while it works and holds the finished turn after', () => {
  const working = rowsOf(one([agentRow('a1', { startedAt: 30000 })], {}, 60000))[0];
  assert.strictEqual(working.right, '0:30');
  const done = rowsOf(one([agentRow('a1', { status: 'done', startedAt: 0, endedAt: 45000 })], {}, 90000))[0];
  assert.strictEqual(done.right, '0:45');
});

// ---- 5. note line ----

test('5 note: current tool with the clock while it runs, time ago after it returned', () => {
  const running = rowsOf(one([agentRow('a1', { current: call('Bash: sleep 90', 0), last: [call('Bash: sleep 90', 0)] })], {}, 42000))[0];
  assert.deepStrictEqual(running.note, { text: 'Bash: sleep 90', wait: '0:42', colorKey: 'muted' });
  const back = rowsOf(one([agentRow('a1', { current: null, last: [call('Bash: sleep 90', 0, 42000)] })], {}, 50000))[0];
  assert.deepStrictEqual(back.note, { text: 'Bash: sleep 90', wait: '0:08 ago', colorKey: 'muted' });
  assert.strictEqual(rowsOf(one([agentRow('a1')], {}, 1000))[0].note, null);
});

test('5 note: the label is the data lane label (first non-empty field, first line, last path segment)', () => {
  const label = L.toolLabel('Read', { file_path: '/repo/hooks/register.tsx' });
  const r = rowsOf(one([agentRow('a1', { current: call(label, 0), last: [call(label, 0)] })], {}, 0))[0];
  assert.strictEqual(r.note.text, 'Read: register.tsx');
  assert.strictEqual(L.toolLabel('Bash', { description: 'Run the tests', command: 'npm test\nmore' }), 'Bash: Run the tests');
});

test('5 note: idle shows the cache countdown from the 1 h TTL, soon under 5 min, then cold', () => {
  const at = (now, o) => rowsOf(one([agentRow('a1', { status: 'idle', lastApiAt: 0, lastActivityAt: 0, ...o })], {}, now))[0];
  assert.deepStrictEqual(at(10 * MIN).note, { text: 'idle · cache 50m left', wait: null, colorKey: 'muted' });
  assert.strictEqual(at(10 * MIN).cache, '▰▰▰▰▰ 50m left');
  assert.deepStrictEqual([at(56 * MIN).note.text, at(56 * MIN).note.colorKey, at(56 * MIN).colorKey], ['idle · cache 4m left', 'blocked', 'blocked']);
  assert.strictEqual(at(56 * MIN).cache, '▰▱▱▱▱ 4m left');
  assert.strictEqual(at(55 * MIN).colorKey, 'muted');
  assert.deepStrictEqual([at(60 * MIN).note.text, at(60 * MIN).cache, at(61 * MIN).note.text], ['idle · cache cold', '▱▱▱▱▱ cold', 'idle · cache cold']);
  assert.strictEqual(at(4.5 * MIN, { ttlMs: 5 * MIN }).note.text, 'idle · cache 1m left');
});

test('5 note: the countdown uses logic.js constants, not a 5 min cold limit', () => {
  assert.strictEqual(L.COLD_MS, HOUR);
  const r = rowsOf(one([agentRow('a1', { status: 'idle', lastApiAt: 0, ttlMs: 0 })], {}, 30 * MIN))[0];
  assert.strictEqual(r.note.text, 'idle · cache 30m left'); // ttlMs missing -> COLD_MS
});

test('5 note: quiet after 3 min without a call or return; the tool name stays, the color turns', () => {
  const at = (now, o) => rowsOf(one([agentRow('a1', { current: null, last: [call('Read: register.tsx', 0, 0)], ...o })], {}, now))[0];
  const calm = at(179000);
  assert.deepStrictEqual([calm.isQuiet, calm.note.colorKey], [false, 'muted']);
  const quiet = at(180000);
  assert.deepStrictEqual([quiet.isQuiet, quiet.note], [true, { text: 'Read: register.tsx', wait: '3:00 ago', colorKey: 'blocked' }]);
  assert.strictEqual(L.QUIET_MS, 3 * MIN);
});

test('5 note: no tool set gives "no tool call" once quiet; a running call counts from its start', () => {
  const none = (now) => rowsOf(one([agentRow('a1')], {}, now))[0];
  assert.strictEqual(none(179000).note, null);
  assert.deepStrictEqual([none(180000).isQuiet, none(180000).note], [true, { text: 'no tool call · 3:00', wait: null, colorKey: 'blocked' }]);
  const open = rowsOf(one([agentRow('a1', { startedAt: 0, current: call('Bash: make', 10000), last: [call('Bash: make', 10000)] })], {}, 189000))[0];
  assert.deepStrictEqual([open.isQuiet, open.note.wait], [false, '2:59']);
  const open2 = rowsOf(one([agentRow('a1', { startedAt: 0, current: call('Bash: make', 10000), last: [call('Bash: make', 10000)] })], {}, 190000))[0];
  assert.deepStrictEqual([open2.isQuiet, open2.note.wait], [true, '3:00']);
});

// ---- 6. lanes ----

test('6 lanes: the lane comes from the description prefix, case-insensitive', () => {
  assert.deepStrictEqual(['Lane 1: a', 'lane 12:b', 'LANE 3:   c', 'Lane x: d', 'a Lane 1: b', '', null].map(V.laneOf), [1, 12, 3, null, null, null, null]);
});

test('6 lanes: five fixed colors, lane 5 is the theme foreground, lane 6 takes lane 1, no lane is muted', () => {
  assert.strictEqual(V.LANE_COLORS[4], 'foreground');
  const agents = [1, 2, 3, 4, 5, 6].map((n) => agentRow(`a${n}`, { description: `Lane ${n}: work`, startedAt: n })).concat(agentRow('a7', { description: 'scan', startedAt: 7 }));
  const cs = cardsOf(one(agents));
  assert.deepStrictEqual(cs.map((c) => c.edgeKey), ['#c08cff', '#5ce1e6', '#ff79e0', '#6aa6ff', 'foreground', '#c08cff', 'muted']);
  assert.deepStrictEqual(cs.map((c) => c.heading?.colorKey ?? null), ['#c08cff', '#5ce1e6', '#ff79e0', '#6aa6ff', 'foreground', '#c08cff', null]);
  assert.ok(cs.every((c) => c.rows.every((r) => r.edgeKey === c.edgeKey)));
});

// ---- 7. sibling order ----

test('7 order: a lane stays together at the place of its first agent, others by start', () => {
  const a = (id, desc, startedAt, o) => agentRow(id, { description: desc, startedAt, ...o });
  const agents = [a('a4', 'scan', 40), a('a3', 'Lane 1: review', 30), a('a2', 'lane 2: write plan', 20), a('a1', 'Lane 1: implement', 10)];
  assert.deepStrictEqual(ids(cardsOf(one(agents)).map((c) => c.rows[0])), ['a1', 'a3', 'a2', 'a4']);
  assert.deepStrictEqual(V.byLane([{ id: 1, lane: 2 }, { id: 2, lane: null }, { id: 3, lane: 2 }, { id: 4, lane: 1 }, { id: 5, lane: 1 }]).map((x) => x.id), [1, 3, 2, 4, 5]);
});

test('7 order: only the session root groups by lane; nested agents sit under their parent, also by lane then start', () => {
  const a = (id, desc, startedAt, parentId) => agentRow(id, { description: desc, startedAt, parentId });
  const agents = [a('p', 'Lane 1: parent', 0), a('k1', 'Lane 2: x', 10, 'p'), a('k2', 'Lane 1: y', 11, 'p'), a('k3', 'Lane 2: z', 12, 'p'), a('q', 'Lane 2: other root', 5)];
  const cs = cardsOf(one(agents));
  assert.deepStrictEqual(cs.map((c) => c.id), ['p', 'q']);
  assert.deepStrictEqual(ids(cs[0].rows), ['p', 'k1', 'k3', 'k2']);
});

// ---- 8. cards ----

test('8 cards: a 3-level tree gets the pads, the continuation and the gap', () => {
  const a = (id, startedAt, parentId) => agentRow(id, { startedAt, parentId });
  const cs = cardsOf(one([a('r', 0), a('c1', 1, 'r'), a('g1', 2, 'c1'), a('g2', 3, 'c1'), a('c2', 4, 'r')]));
  assert.strictEqual(cs.length, 1);
  const c = cs[0];
  assert.deepStrictEqual(c.rows.map((r) => [r.id, r.depth, r.pad, r.cont]), [
    ['r', 0, '', ''], ['c1', 1, '  ├ ', '  │ '], ['g1', 2, '  │ ├ ', '  │ │ '], ['g2', 2, '  │ └ ', '  │   '], ['c2', 1, '  └ ', '    '],
  ]);
  assert.deepStrictEqual([c.state, c.what, c.gap, c.colorKey], ['working', ['4 agents inside'], true, 'working']);
});

test('8 cards: an orphan hangs under main as its own card; a lone agent has no gap', () => {
  const cs = cardsOf(one([
    agentRow('a1', { startedAt: 1 }), agentRow('a2', { startedAt: 2, parentId: 'a1' }),
    agentRow('a3', { startedAt: 3 }), agentRow('a4', { startedAt: 4, parentId: 'gone', orphan: true }),
  ]));
  assert.deepStrictEqual(cs.map((c) => c.id), ['a1', 'a3', 'a4']);
  assert.deepStrictEqual(cs.map((c) => [c.what, c.gap]), [[['1 agent inside'], true], [[], false], [[], false]]);
  assert.deepStrictEqual(ids(cs[0].rows), ['a1', 'a2']);
});

test('8 cards: a parent cycle that the data lane flagged becomes a card instead of looping', () => {
  const cs = cardsOf(one([agentRow('a', { startedAt: 1, parentId: 'b', orphan: true }), agentRow('b', { startedAt: 2, parentId: 'a' })]));
  assert.deepStrictEqual(cs.map((c) => ids(c.rows)), [['a', 'b']]);
});

test('8 cards: title words: before /clear, N inside, sent to main, in that order; other states use the raw status', () => {
  const agents = [
    agentRow('a1', { startedAt: 1, past: true, sentToMain: true, status: 'done' }), agentRow('k1', { startedAt: 2, parentId: 'a1' }), agentRow('k2', { startedAt: 3, parentId: 'a1' }),
    agentRow('a2', { startedAt: 4, status: 'pending' }),
  ];
  const cs = cardsOf(one(agents));
  assert.deepStrictEqual([cs[0].state, cs[0].what], ['done', ['before /clear', '2 agents inside', '✉ sent to main']]);
  assert.deepStrictEqual([cs[1].state, cs[1].what], ['pending', []]);
  assert.strictEqual(cs[0].rows[0].mark, ''); // the card's own mark is in its title
});

test('8 cards: hidden children do not count as inside and leave no gap', () => {
  const agents = [agentRow('p', { startedAt: 0 }), agentRow('k', { startedAt: 1, parentId: 'p', status: 'done', endedAt: 5 })];
  const c = cardsOf(one(agents, { hideDone: true }))[0];
  assert.deepStrictEqual([ids(c.rows), c.what, c.gap], [['p'], [], false]);
});

// ---- 9. lane headings ----

test('9 heading: over the first card of a lane only, with the branch of the first agent of that lane that has one', () => {
  const a = (id, desc, startedAt, o) => agentRow(id, { description: desc, startedAt, ...o });
  const agents = [
    a('a1', 'Lane 1: implement acc-vc9', 1, { status: 'done', endedAt: 9, worktree: true, branch: 'feat-x' }),
    a('a2', 'lane 2: write plan', 2), a('a3', 'Lane 1: review', 3), a('a4', 'scan', 4),
  ];
  const cs = cardsOf(one(agents));
  assert.deepStrictEqual(cs.map((c) => c.id), ['a1', 'a3', 'a2', 'a4']);
  assert.deepStrictEqual(cs.map((c) => c.heading?.text ?? null), ['Lane 1 · feat-x', null, 'Lane 2', null]);
  assert.deepStrictEqual(cs[0].heading, { lane: 1, text: 'Lane 1 · feat-x', colorKey: '#c08cff' });
});

test('9 heading: the branch of an agent in the main checkout is not shown; the first of the lane with a branch wins', () => {
  const a = (id, startedAt, o) => agentRow(id, { description: `Lane 1: ${id}`, startedAt, branch: 'master', ...o });
  assert.strictEqual(cardsOf(one([a('a1', 1), a('a2', 2)]))[0].heading.text, 'Lane 1');
  assert.strictEqual(cardsOf(one([a('a1', 1), a('a2', 2, { worktree: true, branch: 'b2' }), a('a3', 3, { worktree: true, branch: 'b3' })]))[0].heading.text, 'Lane 1 · b2');
});

// ---- 10. row name, mark, model ----

test('10 names: the top agent loses the Lane N: prefix, a nested one keeps its description, name wins', () => {
  const agents = [
    agentRow('p', { description: 'Lane 2: build it', startedAt: 0 }),
    agentRow('k', { description: 'Lane 2: nested', startedAt: 1, parentId: 'p' }),
    agentRow('n', { description: '', name: 'Explore', startedAt: 2 }),
  ];
  const r = rowsOf(one(agents));
  assert.deepStrictEqual(r.map((x) => x.name), ['build it', 'Lane 2: nested', 'Explore']);
  const named = V.adaptSession(sess('t', [agentRow('z', { description: 'Lane 1: q', name: 'q' })])).agents[0];
  assert.strictEqual(named.name, null); // the data lane name is already cut; the view cuts itself
});

test('10 mark: only a nested agent that sent to main gets the envelope; a top agent shows it in the title', () => {
  const agents = [
    agentRow('p', { startedAt: 0, sentToMain: true }), agentRow('k1', { startedAt: 1, parentId: 'p', sentToMain: true }), agentRow('k2', { startedAt: 2, parentId: 'p' }),
  ];
  assert.deepStrictEqual(rowsOf(one(agents)).map((r) => r.mark), ['', '✉ ', '']);
});

test('10 model: short form of the full id, a star when the mod set it', () => {
  const agents = [agentRow('a1', { modelId: 'claude-haiku-4-5', isStar: true, route: 'cheap' }), agentRow('a2', { modelId: null, model: 'sonnet' }), agentRow('a3', { modelId: null, model: null })];
  assert.deepStrictEqual(rowsOf(one(agents)).map((r) => r.model), ['haiku 4.5*', 'sonnet', '']);
});

// ---- 11. lane time bar ----

test('11 laneCells: width, proportions, at least one cell for a quick run, clamped', () => {
  assert.strictEqual(V.laneCells(0, 30000, 0, 60000, 26), '▆'.repeat(13) + ' '.repeat(13));
  assert.strictEqual(V.laneCells(30000, 60000, 0, 60000, 26), ' '.repeat(13) + '▆'.repeat(13));
  assert.strictEqual(V.laneCells(30000, 30000, 0, 60000, 10), ' '.repeat(5) + '▆' + ' '.repeat(4));
  assert.strictEqual(V.laneCells(5000, 5000, 0, 60000, 10), '▆' + ' '.repeat(9));
  assert.strictEqual(V.laneCells(0, 0, 0, 0, 4), '▆   ');
  assert.strictEqual(V.laneCells(-5, 999999, 0, 100, 5), '▆▆▆▆▆');
  assert.strictEqual(V.laneCells(100, 200, 0, 100, 5).length, 5);
});

test('11 axis: from the first start to now, or to the last end when nothing works; one run per row', () => {
  const working = one([agentRow('a1', { status: 'done', startedAt: 0, endedAt: 30000 }), agentRow('a2', { startedAt: 30000 })], {}, 60000);
  const x = blocks(working)[0];
  assert.deepStrictEqual(x.axis, { t0: 0, t1: 60000 });
  assert.deepStrictEqual(x.cards.map((c) => c.rows[0].run), [{ from: 0, to: 30000 }, { from: 30000, to: 60000 }]);
  assert.strictEqual(x.main.run, null);
  const idle = one([agentRow('a1', { status: 'done', startedAt: 0, endedAt: 30000 }), agentRow('a2', { status: 'idle', startedAt: 30000, lastActivityAt: 45000 })], {}, 60000);
  assert.deepStrictEqual(blocks(idle)[0].axis, { t0: 0, t1: 45000 });
  assert.deepStrictEqual(working.summary.axis, { t0: 0, t1: 60000 });
});

test('11 axis: rows hidden by a filter do not move it; no rows gives null', () => {
  const agents = [agentRow('old', { status: 'done', startedAt: 0, endedAt: 1000 }), agentRow('a1', { startedAt: 50000 })];
  assert.deepStrictEqual(blocks(one(agents, {}, 60000))[0].axis, { t0: 0, t1: 60000 });
  assert.deepStrictEqual(blocks(one(agents, { hideDone: true }, 60000))[0].axis, { t0: 50000, t1: 60000 });
  assert.deepStrictEqual(blocks(one(agents, { cleared: ['old'] }, 60000))[0].axis, { t0: 50000, t1: 60000 });
  assert.strictEqual(blocks(one([], {}, 60000))[0].axis, null);
  assert.strictEqual(board([sess('t1', [])]).summary.axis, null);
});

test('11 axis: each session has its own axis, the summary holds the union', () => {
  const b = board([sess('t1', [agentRow('a1', { startedAt: 0 })], { agent: { seq: 2 } }), sess('t2', [agentRow('b1', { startedAt: 100000 })], { agent: { seq: 1 } })], {}, 120000);
  assert.deepStrictEqual(blocks(b).map((x) => x.axis), [{ t0: 0, t1: 120000 }, { t0: 100000, t1: 120000 }]);
  assert.deepStrictEqual(b.summary.axis, { t0: 0, t1: 120000 });
});

// ---- 12. footers ----

test('12 footers: star, skip and quiet follow the shown rows; the texts are constants', () => {
  assert.deepStrictEqual(V.FOOTER_TEXT, {
    star: '* model set by mod: click the row for why',
    skip: '✉ yellow: sent to main, not to its parent',
    quiet: '└ yellow: no tool call or return for 3:00',
  });
  const none = blocks(one([agentRow('a1', { startedAt: 0, current: null, last: [call('Bash: x', 0, 100000)] })], {}, 100000))[0].footers;
  assert.deepStrictEqual(none, { star: false, skip: false, quiet: false });
  const star = one([agentRow('a1', { isStar: true })], {}, 1);
  assert.deepStrictEqual(blocks(star)[0].footers, { star: true, skip: false, quiet: false });
  assert.deepStrictEqual(star.summary.footers, { star: true, skip: false, quiet: false });
});

test('12 footers: skip needs a NESTED row that sent to main; quiet comes from a row or from main', () => {
  const top = one([agentRow('a1', { sentToMain: true })], {}, 1);
  assert.strictEqual(blocks(top)[0].footers.skip, false);
  const nested = one([agentRow('p'), agentRow('k', { parentId: 'p', sentToMain: true, startedAt: 1 })], {}, 1);
  assert.strictEqual(blocks(nested)[0].footers.skip, true);
  const quietRow = one([agentRow('a1')], {}, 200000);
  assert.deepStrictEqual([blocks(quietRow)[0].footers.quiet, quietRow.summary.footers.quiet], [true, true]);
  const quietMain = board([sess('t1', [], { agent: { status: 'working' }, seenAt: 0 })], {}, 200000);
  assert.strictEqual(blocks(quietMain)[0].footers.quiet, true);
});

test('12 footers: a footer that only a hidden row would show is off', () => {
  const agents = [agentRow('p', { status: 'done', endedAt: 5, startedAt: 0 }), agentRow('k', { parentId: 'p', status: 'done', endedAt: 5, sentToMain: true, startedAt: 1 })];
  assert.strictEqual(blocks(one(agents, {}, 10))[0].footers.skip, true);
  assert.strictEqual(blocks(one(agents, { hideDone: true }, 10))[0].footers.skip, false);
});

// ---- 13. filters ----

test('13 trees: isDoneTree and isEndedTree look at the whole child list', () => {
  const n = (kind, ...kids) => ({ kind, kids });
  assert.strictEqual(V.isDoneTree(n('done', n('done'), n('done', n('done')))), true);
  assert.strictEqual(V.isDoneTree(n('done', n('working'))), false);
  assert.strictEqual(V.isDoneTree(n('done', n('failed'))), false);
  assert.strictEqual(V.isDoneTree(n('failed')), false);
  assert.strictEqual(V.isEndedTree(n('done', n('failed'))), true);
  assert.strictEqual(V.isEndedTree(n('failed', n('done', n('failed')))), true);
  assert.strictEqual(V.isEndedTree(n('done', n('idle'))), false);
  assert.strictEqual(V.isEndedTree(n('idle')), false);
});

test('13 hide done: returned agents go, failed ones and a returned parent of a live child stay', () => {
  const agents = [
    agentRow('a1', { status: 'done', startedAt: 1, endedAt: 2 }),
    agentRow('a2', { status: 'failed', endReason: 'task-notification failed', startedAt: 2, endedAt: 3 }),
    agentRow('a3', { status: 'done', startedAt: 3, endedAt: 4 }),
    agentRow('a4', { parentId: 'a3', startedAt: 4 }),
  ];
  assert.deepStrictEqual(ids(rowsOf(one(agents, {}, 10))), ['a1', 'a2', 'a3', 'a4']);
  const hidden = one(agents, { hideDone: true }, 10);
  assert.deepStrictEqual(ids(rowsOf(hidden)), ['a2', 'a3', 'a4']);
  assert.deepStrictEqual(hidden.summary.counts, [{ kind: 'working', n: 1 }, { kind: 'failed', n: 1 }, { kind: 'done', n: 2 }]);
});

test('13 hide done: a done child of a live parent is hidden, the parent stays', () => {
  const agents = [agentRow('p', { startedAt: 0 }), agentRow('k', { parentId: 'p', status: 'done', startedAt: 1, endedAt: 2 })];
  assert.deepStrictEqual(ids(rowsOf(one(agents, { hideDone: true }, 10))), ['p']);
});

test('13 cleared: dropped only while ended; an agent that runs again shows again', () => {
  const view = { cleared: ['a1', 'a2', 'a3'] };
  const agents = [
    agentRow('a1', { status: 'done', endedAt: 5 }), agentRow('a2', { status: 'failed', endReason: 'task-notification failed', endedAt: 5 }),
    agentRow('a3', { status: 'running' }), agentRow('a4', { status: 'idle' }),
  ];
  assert.deepStrictEqual(ids(rowsOf(one(agents, view, 10))), ['a3', 'a4']);
  assert.deepStrictEqual(ids(rowsOf(one(agents, { cleared: ['a4'] }, 10))), ['a1', 'a2', 'a3', 'a4']);
});

test('13 hide past: rows before /clear are dropped; the others stay', () => {
  const agents = [agentRow('old', { past: true, status: 'done', endedAt: 1 }), agentRow('new', { startedAt: 5 })];
  assert.deepStrictEqual(ids(rowsOf(one(agents, {}, 10))), ['old', 'new']);
  assert.deepStrictEqual(ids(rowsOf(one(agents, { hidePast: true }, 10))), ['new']);
});

test('13 endedTreeIds: every ended tree at any depth, not a done parent of a live child', () => {
  const agents = [
    agentRow('a1', { status: 'done', startedAt: 1, endedAt: 2 }),
    agentRow('a2', { status: 'failed', endReason: 'task-notification failed', startedAt: 2, endedAt: 3 }),
    agentRow('a3', { status: 'done', startedAt: 3, endedAt: 4 }), agentRow('a4', { parentId: 'a3', startedAt: 4 }),
    agentRow('p', { startedAt: 5 }), agentRow('k', { parentId: 'p', status: 'done', startedAt: 6, endedAt: 7 }),
    agentRow('a5', { status: 'idle', startedAt: 8 }),
  ];
  const data = { sessions: [sess('t1', agents)] };
  assert.deepStrictEqual(V.endedTreeIds(data, {}, 10), ['a1', 'a2', 'k']);
  assert.deepStrictEqual(V.endedTreeIds(data, { hideDone: true }, 10), ['a1', 'a2', 'k']); // hidden rows are included
  assert.deepStrictEqual(V.endedTreeIds(data, { cleared: ['a1'] }, 10), ['a2', 'k']);
  assert.deepStrictEqual(V.endedTreeIds({ sessions: [] }, {}, 0), []);
});

// ---- 14. no wall clock ----

test('14 now is an argument: the same data at two times gives two clocks', () => {
  const a = [agentRow('a1', { startedAt: 0 })];
  assert.strictEqual(rowsOf(one(a, {}, 61000))[0].right, '1:01');
  assert.strictEqual(rowsOf(one(a, {}, 125000))[0].right, '2:05');
});

const SRC = readFileSync(fileURLToPath(new URL('./view.js', import.meta.url)), 'utf8');

test('14 source: no wall clock, no Herdr or gpui import, the INPUT list heads the file', () => {
  assert.ok(!/Date\.now|new Date|performance\.now/.test(SRC));
  assert.ok(!/from\s+['"](herdr|gpui-kit|gpui-base)['"]/.test(SRC));
  assert.deepStrictEqual([...SRC.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]), ['./logic.js']);
  const head = SRC.slice(0, SRC.indexOf('import '));
  assert.ok(/INPUT/.test(head) && /ADAPTER/.test(head) && /OUTPUT/.test(head));
});

test('14 source: adaptSession is the only reader of the data lane names', () => {
  const start = SRC.indexOf('// ---- the adapter');
  const end = SRC.indexOf('// ---- the board ----');
  const adapter = SRC.slice(start, end);
  const rest = SRC.slice(0, start) + SRC.slice(end);
  const dataNames = ['sentToMain', 'lastApiAt', 'lastActivityAt', 'ttlMs', 'startedAt', 'endedAt', 'toolCount', 'failCount', 'modelId', 'worktree', 'current', 'orphan', 'turnStartedAt', 'turnMs'];
  for (const name of dataNames) {
    assert.ok(new RegExp(`\\b${name}\\b`).test(adapter), `${name} is read in the adapter`);
    // the doc comment at the top names them only as view side names or not at all
    assert.ok(!new RegExp(`\\b${name}\\b`).test(rest.replace(/^\/\/.*$/gm, '')), `${name} is read outside the adapter`);
  }
});

// ---- the adapter and the data lane ----

test('adapter: maps AgentRow names to the view names', () => {
  const raw = agentRow('a1', {
    parentId: 'p', description: 'Lane 2: write plan', status: 'done', endReason: null, modelId: 'claude-haiku-4-5', model: 'haiku',
    tokens: 10, cached: 20, toolCount: 3, failCount: 1, current: null, last: [call('Read: x', 1000, 2000), call('Bash: y', 3000, 4000, true)],
    reportWords: 120, startedAt: 1000, endedAt: 9000, lastActivityAt: 9000, lastApiAt: 8500, ttlMs: 300000, sentToMain: true, past: true,
    worktree: true, branch: 'feat-x', flashAt: 8800,
  });
  const a = V.adaptSession(sess('t1', [raw])).agents[0];
  assert.deepStrictEqual(a, {
    id: 'a1', parentId: 'p', isOrphan: false, description: 'Lane 2: write plan', name: null, status: 'completed', endReason: null,
    model: 'claude-haiku-4-5', isStar: false, route: null, tokens: 10, cached: 20, tools: 3, fails: 1,
    tool: 'Bash: y', last: [{ label: 'Read: x', start: 1000, end: 2000, isError: false }, { label: 'Bash: y', start: 3000, end: 4000, isError: true }],
    reportWords: 120, start: 1000, end: 9000, ms: 8000, since: null, lastEventAt: 8500, cacheTtlMs: 300000,
    branch: 'feat-x', isToMain: true, isPast: true, isDone: true, flashAt: 8800,
  });
});

test('adapter: status, end reason, time and branch rules', () => {
  const ad = (o) => V.adaptSession(sess('t1', [agentRow('a1', o)])).agents[0];
  assert.deepStrictEqual(['running', 'idle', 'done', 'failed', 'killed'].map((s) => ad({ status: s }).status), ['running', 'idle', 'completed', 'failed', 'killed']);
  assert.deepStrictEqual(['stoppedByUser', 'task-notification killed', 'task-notification stopped', 'task-notification failed', 'owner gone', null].map((e) => ad({ endReason: e }).endReason),
    ['stopped', 'killed', 'stopped', 'failed', 'gone', null]);
  const running = ad({ status: 'running', startedAt: 500 });
  assert.deepStrictEqual([running.since, running.ms, running.isDone, running.end], [500, 0, false, null]);
  const idle = ad({ status: 'idle', startedAt: 500, lastActivityAt: 2500 });
  assert.deepStrictEqual([idle.since, idle.ms, idle.isDone], [null, 2000, true]);
  assert.deepStrictEqual([ad({ branch: 'master', worktree: false }).branch, ad({ branch: 'b', worktree: true }).branch, ad({ branch: null, worktree: true }).branch], [null, 'b', null]);
  assert.strictEqual(ad({ lastApiAt: null, lastActivityAt: 77 }).lastEventAt, 77);
  assert.strictEqual(ad({ ttlMs: 0 }).cacheTtlMs, HOUR);
  assert.strictEqual(ad({ modelId: null, model: 'haiku' }).model, 'haiku');
  assert.deepStrictEqual([ad({ description: '', name: 'Explore' }).name, ad({ description: 'x', name: 'x' }).name], ['Explore', null]);
});

test('adapter: the tool is the open call, else the latest call; null with none', () => {
  const ad = (o) => V.adaptSession(sess('t1', [agentRow('a1', o)])).agents[0].tool;
  assert.strictEqual(ad({ current: call('A', 1), last: [call('B', 0, 1), call('A', 1)] }), 'A');
  assert.strictEqual(ad({ current: null, last: [call('B', 0, 1)] }), 'B');
  assert.strictEqual(ad({}), null);
});

test('adapter: session header and main take Herdr names; a missing part does not throw', () => {
  const s = V.adaptSession(sess('t1', [], { agent: { space_name: 'sp', tab_name: 'tb', title: 'ti', status: 'working', seq: 8, cwd: '/p', branch: 'br' }, main: { name: 'my session' }, seenAt: 3 }));
  assert.deepStrictEqual(s.session, { terminal: 't1', sessionId: 'sid-t1', space_name: 'sp', tab_name: 'tb', title: 'ti', status: 'working', seq: 8, cwd: '/p', branch: 'br', name: 'my session', hasModel: true });
  assert.deepStrictEqual([s.main.status, s.main.since, s.main.isDone, s.main.model], ['running', 3, false, 'claude-opus-5-5']);
  const bare = V.adaptSession({});
  assert.deepStrictEqual([bare.session.terminal, bare.session.status, bare.agents, bare.session.hasModel], [null, 'idle', [], false]);
  assert.doesNotThrow(() => V.buildBoard(undefined, undefined, 0));
  assert.doesNotThrow(() => V.buildBoard({ sessions: [{}] }, {}, 0));
});

test('adapter: main.start is the MainRow startedAt of the real buildSessionModel output', () => {
  const model = L.buildSessionModel({ session: { key: 't1', terminal: 't1', sessionId: 'sid', cwd: '/w', name: 'n', status: 'busy' },
    main: L.foldTranscript(null, JSON.stringify({ type: 'user', timestamp: '2026-01-01T00:00:07.000Z', message: { role: 'user', content: 'hi' } }) + '\n'), agents: [], ownerAlive: true });
  assert.ok(model.main.startedAt > 0);
  assert.strictEqual(V.adaptSession({ agent: { status: 'idle' }, model }).main.start, model.main.startedAt);
  assert.strictEqual(V.adaptSession({}).main.start, null);
});

test('contract: the names the adapter reads exist in the real buildSessionModel output', () => {
  const meta = JSON.stringify({ agentType: 'general-purpose', description: 'Lane 1: x', toolUseId: 'toolu_x', spawnDepth: 1, model: 'haiku' });
  const model = L.buildSessionModel({
    session: { key: 't1', terminal: 't1', sessionId: 'sid', cwd: '/w', name: 'n', status: 'busy' }, main: null,
    agents: [{ id: 'agent-a1', metaText: meta, state: L.foldTranscript(null, ''), mtimeMs: 5 }], ownerAlive: true,
  });
  const agentNames = ['id', 'parentId', 'orphan', 'description', 'name', 'status', 'endReason', 'model', 'modelId', 'isStar', 'route', 'tokens', 'cached', 'toolCount',
    'failCount', 'current', 'last', 'reportWords', 'startedAt', 'endedAt', 'lastActivityAt', 'lastApiAt', 'ttlMs', 'worktree', 'branch', 'sentToMain', 'past', 'turnStartedAt', 'turnMs'];
  const mainNames = ['model', 'ttlMs', 'lastApiAt', 'cwd', 'branch', 'name', 'tokens', 'cached', 'toolCount', 'failCount', 'current', 'last', 'turnStartedAt', 'turnMs'];
  for (const k of agentNames) assert.ok(k in model.agents[0], `AgentRow.${k}`);
  for (const k of mainNames) assert.ok(k in model.main, `MainRow.${k}`);
  for (const k of ['terminal', 'sessionId']) assert.ok(k in model, `session.${k}`);
});

const FA = fileURLToPath(new URL('./fixtures/agents/', import.meta.url));
const fa = (n) => readFileSync(FA + n, 'utf8');

test('data lane to view: real transcripts give a worktree agent that sent to main and a stopped agent', () => {
  const link = { key: 't1', terminal: 't1', sessionId: '00000000-0000-4000-8000-0000000000a1', cwd: '/Users/example/dev/exampleapp', name: 'n', status: 'busy' };
  const mk = (id, metaFile, jsonl) => ({ id, metaText: fa(metaFile), state: L.foldTranscript(null, fa(jsonl)), mtimeMs: 0 });
  const model = L.buildSessionModel({
    session: link, main: L.foldTranscript(null, fa('observed-main-notices.jsonl')), ownerAlive: true,
    agents: [mk('agent-a17e4827b506d7c5c', 'observed-worktree-sendmain.meta.json', 'observed-worktree-sendmain.jsonl'), mk('agent-ad16dfa7887a564a0', 'observed-stopped.meta.json', 'observed-stopped.jsonl')],
  });
  const raw = { agent: herdr('t1', { status: 'working', space_name: 'real' }), model, seenAt: 0 };
  const b = V.buildBoard({ sessions: [raw] }, {}, Date.UTC(2026, 9, 31));
  const x = blocks(b)[0];
  assert.strictEqual(x.session.sessionId, link.sessionId);
  const rows = x.cards.flatMap((c) => c.rows);
  assert.strictEqual(rows.length, 2);
  const wt = rows.find((r) => r.id === 'a17e4827b506d7c5c');
  assert.deepStrictEqual([wt.kind, wt.raw.isToMain, wt.model], ['done', true, 'haiku 5.5']);
  const stopped = rows.find((r) => r.id === 'ad16dfa7887a564a0');
  assert.strictEqual(stopped.kind, 'failed');
  assert.ok(stopped.right.length > 0);
  assert.ok(b.summary.counts.length > 0);
});

// Turn time: the adapter reads turnStartedAt and turnMs, filled by the real foldTranscript and buildSessionModel (no stub row).
test('data lane to view: turn time comes from the real turn fields', () => {
  const link = { key: 't1', terminal: 't1', sessionId: '00000000-0000-4000-8000-0000000000a1', cwd: '/Users/example/dev/exampleapp', name: 'n', status: 'busy' };
  const mk = (id, metaFile, text) => ({ id, metaText: fa(metaFile), state: L.foldTranscript(null, text), mtimeMs: 0 });
  const at = (iso) => Date.parse(iso);
  const T = at('2026-10-31T00:50:00.000Z');
  // an agent that finished one turn at 10 s, then got a message at 100 s (an origin on a meta record) and runs its second turn
  const rec = (sec, type, message, extra = {}) => `${JSON.stringify({ type, timestamp: new Date(T + sec * 1000).toISOString(), cwd: link.cwd, message, ...extra })}\n`;
  const resumed = rec(0, 'user', { role: 'user', content: 'x' }) + rec(10, 'assistant', { id: 'm1', content: [{ type: 'text', text: 'x' }], stop_reason: 'end_turn' })
    + rec(100, 'user', { role: 'user', content: 'x' }, { isMeta: true, origin: { kind: 'peer' } })
    + rec(101, 'assistant', { id: 'm2', content: [{ type: 'tool_use', id: 'toolu_x', name: 'Bash', input: { command: 'x' } }], stop_reason: 'tool_use' });
  const agents = [
    mk('agent-a9634a6526b05da5f', 'observed-done-bash.meta.json', fa('observed-done-bash.jsonl')),
    mk('agent-ad16dfa7887a564a0', 'observed-stopped.meta.json', fa('observed-stopped.jsonl')),
    mk('agent-ar', 'observed-stopped.meta.json', resumed),
  ];
  const model = (mainText) => L.buildSessionModel({ session: link, main: L.foldTranscript(null, mainText), agents, ownerAlive: true });
  const main = fa('synthetic-main-turns.jsonl'); // turns of 4 s and 1 s, then a prompt at 120 s that is still open
  const now = T + 195000;
  const row = (b, id) => blocks(b)[0].cards.flatMap((c) => c.rows).find((r) => r.id === id);

  // Herdr says working since 150 s (seenAt): the main row counts from the file's turn start (120 s) plus the 5 s of finished turns
  const working = V.buildBoard({ sessions: [{ agent: herdr('t1', { status: 'working' }), model: model(main), seenAt: T + 150000 }] }, {}, now);
  assert.strictEqual(blocks(working)[0].main.right, L.formatClock(5000 + 75000));
  assert.strictEqual(blocks(working)[0].main.right, '1:20');
  // a done agent shows the time of its one turn; a running agent counts from the start of its running turn
  assert.strictEqual(row(working, 'a9634a6526b05da5f').right, '0:16');
  assert.strictEqual(row(working, 'ad16dfa7887a564a0').right, L.formatClock(now - at('2026-10-31T00:45:15.894Z')));
  // the resumed agent: 10 s finished + 95 s since the message at 100 s (now is 195 s), not 195 s since its first record
  assert.strictEqual(row(working, 'ar').right, L.formatClock(10000 + 95000));
  assert.strictEqual(row(working, 'ar').right, '1:45');
  // idle main: the time of the finished turns only
  const idle = V.buildBoard({ sessions: [{ agent: herdr('t1', { status: 'idle' }), model: model(main.split('\n').slice(0, 4).join('\n') + '\n'), seenAt: T }] }, {}, now);
  assert.strictEqual(blocks(idle)[0].main.right, '0:04');
  // no main file linked yet: Herdr's seenAt is the turn start
  const bare = V.buildBoard({ sessions: [{ agent: herdr('t1', { status: 'working' }), model: model(''), seenAt: T + 150000 }] }, {}, now);
  assert.strictEqual(blocks(bare)[0].main.right, L.formatClock(now - (T + 150000)));
});
