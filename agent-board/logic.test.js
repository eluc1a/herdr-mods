import test from 'node:test';
import assert from 'node:assert';
import * as L from './logic.js';

const ag = (o) => ({ app: 'claude-code', space_name: 's', seq: 1, status: 'idle', ...o });

test('status map covers each status', () => {
  assert.deepStrictEqual(
    ['blocked', 'working', 'done', 'idle'].map((s) => [L.statusInfo(s).word, L.statusInfo(s).glyph, L.statusInfo(s).color]),
    [['blocked', '!', 'blocked'], ['working', '●', 'working'], ['done', '✓', 'done'], ['idle', '○', 'idle']],
  );
  assert.strictEqual(L.statusInfo('weird').word, 'idle');
});

test('sort: status order then seq desc', () => {
  const list = [
    ag({ address: 'a', status: 'idle', seq: 9 }),
    ag({ address: 'b', status: 'done', seq: 1 }),
    ag({ address: 'c', status: 'working', seq: 2 }),
    ag({ address: 'd', status: 'working', seq: 5 }),
    ag({ address: 'e', status: 'blocked', seq: 0 }),
  ];
  assert.deepStrictEqual(L.sortAgents(list).map((x) => x.address), ['e', 'd', 'c', 'b', 'a']);
  assert.strictEqual(list[0].address, 'a'); // input not mutated
});

test('group by space keeps sorted order', () => {
  const g = L.groupBySpace([
    ag({ address: 'a', space_name: 'x', status: 'idle' }),
    ag({ address: 'b', space_name: 'y', status: 'blocked' }),
    ag({ address: 'c', space_name: 'x', status: 'working' }),
  ]);
  assert.deepStrictEqual(g.map((x) => x.space), ['y', 'x']);
  assert.deepStrictEqual(g[1].agents.map((x) => x.address), ['c', 'a']);
});

test('clock m:ss', () => {
  assert.strictEqual(L.formatClock(0), '0:00');
  assert.strictEqual(L.formatClock(65000), '1:05');
  assert.strictEqual(L.formatClock(-5), '0:00');
  assert.strictEqual(L.formatClock(600000), '10:00');
});

test('cache countdown boundaries', () => {
  const idle = ag({});
  const at = (elapsed) => L.cacheState(idle, 0, elapsed);
  assert.deepStrictEqual(at(0), { state: 'left', label: 'cache 60:00 left' });
  assert.strictEqual(at(3299999).state, 'left');
  assert.deepStrictEqual(at(3300000), { state: 'left', label: 'cache 5:00 left' }); // exactly 5 min: not yet under
  assert.deepStrictEqual(at(3300001), { state: 'soon', label: 'cache 5:00 left' }); // just under 5 min
  assert.strictEqual(at(3599000).label, 'cache 0:01 left');
  assert.deepStrictEqual(at(3600000), { state: 'cold', label: 'cold' }); // 0 left
  assert.strictEqual(at(7200000).state, 'cold');
});

test('cache countdown only for idle claude-code with a known time', () => {
  assert.strictEqual(L.cacheState(ag({ app: 'codex' }), 0, 1000).state, 'none');
  assert.strictEqual(L.cacheState(ag({ status: 'working' }), 0, 1000).state, 'none');
  assert.strictEqual(L.cacheState(ag({ status: 'done' }), 0, 1000).state, 'none');
  assert.strictEqual(L.cacheState(ag({}), undefined, 1000).state, 'none');
});

test('quiet: working, no seq change for 3 min', () => {
  const w = ag({ status: 'working' });
  assert.strictEqual(L.isQuiet(w, 0, 179999), false);
  assert.strictEqual(L.isQuiet(w, 0, 180000), true);
  assert.strictEqual(L.isQuiet(ag({ status: 'idle' }), 0, 999999), false);
  assert.strictEqual(L.isQuiet(ag({ status: 'blocked' }), 0, 999999), false);
  assert.strictEqual(L.isQuiet(w, undefined, 999999), false);
});

test('takeQuiet: one notify per quiet episode', () => {
  const w = ag({ status: 'working', address: 'a' });
  const n = {};
  assert.strictEqual(L.takeQuiet(n, w, 0, 100000), false);
  assert.strictEqual(L.takeQuiet(n, w, 0, 180000), true);
  assert.strictEqual(L.takeQuiet(n, w, 0, 200000), false);
  assert.strictEqual(L.takeQuiet(n, w, 500000, 700000), true);
});

import { projectDir, cacheState as cs } from './logic.js';

test('projectDir maps cwd like Claude Code', () => {
  assert.equal(projectDir('/Users/a.b/dev/x y'), '-Users-a-b-dev-x-y');
});

test('cacheState honors a per-session ttl', () => {
  const a = { app: 'claude-code', status: 'idle' };
  assert.equal(cs(a, 0, 400000, 300000).state, 'cold');
  assert.equal(cs(a, 0, 400000).state, 'left');
});

// --- Board data 1b: session discovery. Fixtures are in fixtures/sessions/ (spike ss-3in.29).
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const FX = fileURLToPath(new URL('./fixtures/sessions/', import.meta.url));
const fx = (n) => readFileSync(FX + n, 'utf8');
const fxJson = (n) => JSON.parse(fx(n));
// The scan text the shell prints: J lines for the given sessions, then the fixture ps lines.
const scanText = (sessions, ps = fx('ps-filtered.txt')) => sessions.map((s) => `J\t${JSON.stringify(s)}`).join('\n') + '\n' + ps;
const A = fxJson('observed-linked-local.json'); // pid 4153, terminal t3
const B = fxJson('synthetic-same-cwd-second.json'); // pid 4160, terminal t5, same cwd as A
const cc = (address, app = 'claude-code') => ({ address, app });
const link = (sessions, agents, ps) => {
  const { sessions: ss, envByPid } = L.parseSessionScan(scanText(sessions, ps));
  return L.linkSessions({ sessions: ss, envByPid, agents });
};

test('1b case 1: same cwd, different terminals: each session links to its own terminal', () => {
  assert.equal(A.cwd, B.cwd);
  const { links, unlinked } = link([A, B], [cc('t3'), cc('t5')]);
  assert.deepEqual(links.map((l) => [l.key, l.pid, l.sessionId, l.link]), [
    ['t3', 4153, A.sessionId, 'env'], ['t5', 4160, B.sessionId, 'env']]);
  assert.equal(links[0].projectDir, '-Users-example-dev-exampleapp');
  assert.deepEqual(unlinked, []);
  assert.deepEqual(links.map((l) => l.projectDir), ['-Users-example-dev-exampleapp', '-Users-example-dev-exampleapp']);
});

test('1b case 2: procStart differs from the ps start (pid reuse): dropped, does not take the terminal', () => {
  const R = fxJson('synthetic-pid-reused.json'); // pid 4190 claims t3 in ps-filtered.txt
  assert.equal(L.isLiveSession(R, L.parseSessionScan(scanText([R])).envByPid[4190]), false);
  const { links, unlinked } = link([A, R], [cc('t3')]);
  assert.deepEqual(links.map((l) => [l.key, l.pid]), [['t3', 4153]]);
  assert.deepEqual(unlinked, []);
});

test('1b case 2b: a file for a dead pid (no ps line) is dropped', () => {
  const { links, unlinked } = link([fxJson('synthetic-stale-dead-pid.json')], [cc('t3')]);
  assert.deepEqual([links, unlinked], [[], []]);
});

test('1b case 3: kind other than interactive is dropped', () => {
  const { links, unlinked } = link([A, { ...B, kind: 'print' }], [cc('t3'), cc('t5')]);
  assert.deepEqual(links.map((l) => l.key), ['t3']);
  assert.deepEqual(unlinked, []);
});

test('1b case 4 (spike override, no cwd fallback): a session without an env link gets no terminal and no rows', () => {
  const N = fxJson('synthetic-no-link.json'); // alive, no E line
  // One session and one terminal could share a cwd: still no link.
  let r = link([N], [cc('t9')]);
  assert.deepEqual(r.links, []);
  assert.deepEqual(r.unlinked, [{ sessionId: N.sessionId, pid: 4170, terminal: '', reason: 'no link' }]);
  // Two sessions share one cwd with no env link: both unlinked.
  const N2 = { ...N, pid: 4171, sessionId: '00000000-0000-4000-8000-000000000006', procStart: 'Sat Oct 31 00:56:00 2026' };
  r = link([N, N2], [cc('t9')], fx('ps-filtered.txt') + 'L 4171 Sat Oct 31 00:56:00 2026\n');
  assert.deepEqual(r.links, []);
  assert.deepEqual(r.unlinked.map((u) => [u.pid, u.reason]), [[4170, 'no link'], [4171, 'no link']]);
});

test('1b case 5: two sessions claim one terminal: the newest wins, the other is a duplicate', () => {
  const ps = fx('ps-filtered.txt').replace('E 4160 HC_TERMINAL_ID=t5', 'E 4160 HC_TERMINAL_ID=t3');
  const { links, unlinked } = link([A, B], [cc('t3'), cc('t5')], ps);
  assert.deepEqual(links.map((l) => [l.key, l.pid]), [['t3', 4160]]); // B started later than A
  assert.deepEqual(unlinked, [{ sessionId: A.sessionId, pid: 4153, terminal: 't3', reason: 'duplicate' }]);
});

test('1b case 6: a terminal with another app never links', () => {
  const { links, unlinked } = link([A], [cc('t3', 'codex')]);
  assert.deepEqual(links, []);
  assert.deepEqual(unlinked.map((u) => [u.pid, u.reason]), [[4153, 'no link']]);
});

test('1b case 6b: a remote claude-code terminal is unlinked "remote", a local env value with "/" never links', () => {
  const { links, unlinked } = link([A], [cc('t3'), cc('vps/t1')]);
  assert.deepEqual(links.map((l) => l.key), ['t3']);
  assert.deepEqual(unlinked, [{ sessionId: null, pid: null, terminal: 'vps/t1', reason: 'remote' }]);
  const ps = fx('ps-filtered.txt').replace('HC_TERMINAL_ID=t3', 'HC_TERMINAL_ID=vps/t1');
  assert.deepEqual(link([A], [cc('vps/t1')], ps).links, []);
});

test('1b case 7: bad JSON, missing fields, empty text: no throw', () => {
  for (const t of ['', null, undefined, 'garbage', 'J\t{not json', 'J\t', 'E x y', 'L 1', 'J\t{"pid":1}', 'J\t{"sessionId":"a"}',
    'J\t{"pid":"x","sessionId":"a"}', 'J\t{"pid":3,"sessionId":"../x"}', 'J\tnull', 'E 5 HC_TERMINAL_ID']) {
    const r = L.parseSessionScan(t);
    assert.deepEqual(r.sessions, [], String(t));
  }
  assert.deepEqual(L.linkSessions(), { links: [], unlinked: [] });
  assert.deepEqual(L.linkSessions({ sessions: [{ pid: 1 }] }), { links: [], unlinked: [] });
  assert.equal(L.isLiveSession(undefined, undefined), false);
  const r = L.parseSessionScan(scanText([A, B]) + '\nJ\t{broken');
  assert.deepEqual(r.sessions.map((s) => s.pid), [4153, 4160]);
  assert.deepEqual(r.envByPid[4153], { scope: '13062870109942-0123456789abcdef0123456789abcdef', terminal: 't3', lstart: 'Sat Oct 31 00:45:56 2026' });
});

test('1b case 7b: ps pads the start; a day below 10 prints two spaces', () => {
  const s = { ...A, procStart: 'Sun Nov 1 00:45:56 2026' };
  assert.equal(L.isLiveSession(s, { lstart: 'Sun Nov  1 00:45:56 2026    ' }), true);
  assert.equal(L.isLiveSession(s, { lstart: 'Sun Nov  2 00:45:56 2026' }), false);
});

test('1b case 8: sessionsScript reads only <pid>.json and prints only the two HC names from ps eww', () => {
  const t = L.sessionsScript('/h');
  assert.ok(!t.includes('.key'));
  assert.ok(t.includes('[0-9]*.json'));
  const eww = t.split('\n').filter((l) => l.includes('eww'));
  assert.equal(eww.length, 1);
  assert.ok(eww[0].includes('| awk') && eww[0].includes('(HC_TERMINAL_ID|HC_SCOPE)='));
  assert.ok(!/\benv\b|printenv/.test(t));
  assert.ok(t.includes('TZ=UTC ps -o pid=,lstart='));
});

const sh = (script, env) => spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } });

test('1b shell: sessionsScript on a real process leaks no other env value and no .key (macOS)', { skip: process.platform !== 'darwin' }, async () => {
  const home = mkdtempSync(tmpdir() + '/board-home-');
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { // not /bin/sleep: ps hides the environment of system binaries
    env: { PATH: process.env.PATH, HC_TERMINAL_ID: 't42', HC_SCOPE: '1-abc', LEAKME: 'topsecret' } });
  try {
    const dir = home + '/.claude/sessions';
    mkdirSync(dir, { recursive: true });
    const lstart = spawnSync('ps', ['-o', 'lstart=', '-p', String(child.pid)], { encoding: 'utf8', env: { PATH: process.env.PATH, TZ: 'UTC' } }).stdout.trim();
    writeFileSync(`${dir}/${child.pid}.json`, JSON.stringify({ pid: child.pid, sessionId: 'real-1', cwd: '/x', procStart: lstart, kind: 'interactive' }));
    writeFileSync(`${dir}/${child.pid}.key`, 'KEYSECRET');
    writeFileSync(`${dir}/notes.json`, '{"pid":1,"sessionId":"no"}');
    const r = sh(L.sessionsScript(home));
    assert.equal(r.status, 0);
    assert.ok(!/topsecret|KEYSECRET|LEAKME/.test(r.stdout + r.stderr));
    const { sessions, envByPid } = L.parseSessionScan(r.stdout);
    assert.deepEqual(sessions.map((s) => s.sessionId), ['real-1']);
    assert.equal(envByPid[child.pid].terminal, 't42');
    const { links } = L.linkSessions({ sessions, envByPid, agents: [cc('t42')] });
    assert.deepEqual(links.map((l) => [l.key, l.pid]), [['t42', child.pid]]);
    assert.equal(sh(L.sessionsScript(home + '/none')).stdout, ''); // no sessions folder
  } finally { child.kill(); rmSync(home, { recursive: true, force: true }); }
});

// ---- Board data 2: the agent model from the Claude Code files ----

const FA = fileURLToPath(new URL('./fixtures/agents/', import.meta.url));
const fa = (n) => readFileSync(FA + n, 'utf8');
const WT = fa('observed-worktree-sendmain.jsonl'); // 3 lines of one message, 2 parallel tool calls, SendMessage to main, worktree cwd
const DONE = fa('observed-done-bash.jsonl'); // depth 2 (parent not in the fixture), one Bash call, final end_turn text
const STOPPED = fa('observed-stopped.jsonl'); // unfinished, ends with a tool_result
const NOTICES = fa('observed-main-notices.jsonl'); // killed notice for ab376696604860a37, stopped notice for ad16dfa7887a564a0
const SID = '00000000-0000-4000-8000-0000000000a1';
const T0 = Date.UTC(2026, 9, 31);
const ts = (s) => new Date(T0 + s * 1000).toISOString();
const fold = (text, state = null) => L.foldTranscript(state, text);
const usage = (o = {}) => ({ input_tokens: 2, output_tokens: 3, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...o });
const ccu = (m5, h1) => usage({ cache_creation_input_tokens: m5 + h1, cache_creation: { ephemeral_5m_input_tokens: m5, ephemeral_1h_input_tokens: h1 } });
const aLine = (at, { id = 'm1', content = [{ type: 'text', text: 'x' }], stop = null, u, model = 'claude-haiku-5-5' } = {}) =>
  `${JSON.stringify({ type: 'assistant', timestamp: ts(at), cwd: '/w', gitBranch: 'b', agentId: 'a1', message: { id, model, content, stop_reason: stop, ...(u ? { usage: u } : {}) } })}\n`;
const uLine = (at, results = []) => `${JSON.stringify({ type: 'user', timestamp: ts(at), cwd: '/w', gitBranch: 'b', agentId: 'a1',
  message: { role: 'user', content: results.length ? results.map(([id, err]) => ({ type: 'tool_result', tool_use_id: id, content: 'x', ...(err === undefined ? {} : { is_error: err }) })) : 'x' } })}\n`;
const use = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
const call = (at, id, name, input, o = {}) => aLine(at, { id: `m-${id}`, content: [use(id, name, input)], stop: 'tool_use', ...o });
const meta = (o = {}) => JSON.stringify({ agentType: 'general-purpose', description: 'x', toolUseId: 'toolu_x', spawnDepth: 1, ...o });
const agent = (id, m = {}, text = '', mtimeMs = 0) => ({ id, metaText: typeof m === 'string' ? m : meta(m), state: fold(text), mtimeMs });
const SESSION = { key: 't3', terminal: 't3', sessionId: SID, cwd: '/w', name: 'n', status: 'busy' };
const build = (agents, o = {}) => L.buildSessionModel({ session: SESSION, main: null, agents, now: 0, ownerAlive: true, ...o });
const one = (a, o) => build([a], o).agents[0];

test('2 case 1: tokens count a message once however many lines it has; cached is cache_read only', () => {
  const s = fold(WT);
  // s9uNR 3 lines (2+312+30508), FJApc 2 lines (2+220+14657), tMKmF 1 line (2+57+251)
  assert.equal(s.tokens, 30822 + 14879 + 310);
  assert.equal(s.cached, 0 + 30508 + 45165);
  assert.equal(Object.keys(s.usageById).length, 3);
  // the same four lines, early ones with the stub output_tokens, in a row
  const t = [1, 2, 3, 4].map((i) => aLine(i, { id: 'same', content: [{ type: 'text', text: 'x' }], u: usage({ output_tokens: i === 4 ? 900 : 5, cache_read_input_tokens: 7 }) })).join('');
  assert.deepEqual([fold(t).tokens, fold(t).cached], [2 + 900, 7]);
});

test('2 case 1b: the state stays small: 50 usage entries, 5 calls, totals keep the older ones', () => {
  let t = '';
  for (let i = 0; i < 120; i += 1) t += call(i, `c${i}`, 'Bash', { command: 'x' }, { id: `m${i}`, u: usage({ output_tokens: 1 }) }) + uLine(i, [[`c${i}`, false]]);
  const s = fold(t);
  assert.equal(s.tokens, 120 * 3);
  assert.equal(Object.keys(s.usageById).length, 50);
  assert.equal(s.order.length, 50);
  assert.equal(s.last.length, 5);
  assert.equal(s.toolCount, 120);
  assert.deepEqual(s.calls, {});
});

test('2 case 2: cache tier from usage: 5m only, any 1h, none (guess 1h), a later zero record keeps the tier', () => {
  const tier = (...us) => one(agent('a1', {}, us.map((u, i) => aLine(i + 1, { id: `m${i}`, u })).join('')));
  const pick = (r) => [r.ttlTier, r.ttlMs, r.ttlGuess];
  assert.deepEqual(pick(tier(ccu(100, 0))), ['5m', 300000, false]);
  assert.deepEqual(pick(tier(ccu(50, 50))), ['1h', 3600000, false]);
  assert.deepEqual(pick(tier(ccu(0, 100))), ['1h', 3600000, false]);
  assert.deepEqual(pick(tier(usage())), ['1h', 3600000, true]);
  assert.deepEqual(pick(one(agent('a1'))), ['1h', 3600000, true]);
  assert.deepEqual(pick(tier(ccu(100, 0), ccu(0, 0))), ['5m', 300000, false]);
  assert.deepEqual(pick(tier(ccu(0, 100), usage())), ['1h', 3600000, false]);
  assert.deepEqual(pick(tier(ccu(0, 100), ccu(100, 0))), ['5m', 300000, false]); // the latest cache write decides
  assert.equal(fold(WT).tier, '5m'); // the real file
  const r = one(agent('a1', {}, aLine(5, { u: usage() }) + aLine(9, { id: 'm2', u: usage() })));
  assert.equal(r.lastApiAt, T0 + 9000); // the last assistant record with usage
});

test('2 case 3: tool counts, failures, the open call, the last five, the labels', () => {
  const lines = WT.split('\n');
  let s = fold(lines.slice(0, lines.findIndex((l) => l.includes('"tool_result"'))).join('\n') + '\n'); // both parallel tool_use lines, no result yet
  assert.equal(s.toolCount, 2);
  assert.deepEqual(Object.values(s.calls).map((c) => c.label), ['Bash: x', 'ToolSearch: x']);
  assert.deepEqual(one(agent('a1', {}, '')).current, null);
  s = fold(WT);
  assert.deepEqual([s.toolCount, s.failCount, s.calls], [3, 0, {}]); // Bash, ToolSearch, SendMessage
  assert.deepEqual(s.last.map((c) => [c.label, c.isError, c.end !== null]), [['Bash: x', false, true], ['ToolSearch: x', false, true], ['SendMessage: main', false, true]]);

  const text = call(1, 'c1', 'Bash', { command: 'x' }) + uLine(2, [['c1', true]]) + call(3, 'c2', 'Bash', { command: 'x' }) + uLine(4, [['c2', false]])
    + call(5, 'c3', 'Bash', { command: 'x' }) + uLine(6, [['c3']]) + call(7, 'c4', 'Read', { file_path: '/a/b/c.txt' });
  const row = one(agent('a1', {}, text));
  assert.deepEqual([row.toolCount, row.failCount], [4, 1]); // is_error false and absent are not failures
  assert.deepEqual(row.current, { label: 'Read: c.txt', at: T0 + 7000 });
  assert.deepEqual(row.last.map((c) => [c.isError, c.end]), [[true, T0 + 2000], [false, T0 + 4000], [false, T0 + 6000], [false, null]]);

  let many = '';
  for (let i = 0; i < 7; i += 1) many += call(i, `m${i}`, 'Bash', { command: 'x' });
  const r7 = one(agent('a1', {}, many));
  assert.deepEqual([r7.toolCount, r7.last.map((c) => c.id)], [7, ['m2', 'm3', 'm4', 'm5', 'm6']]);
  assert.equal(r7.current.at, T0 + 6000); // two parallel calls: the newest open one

  const dup = call(1, 'c1', 'Bash', { command: 'x' });
  assert.deepEqual([fold(dup + dup).toolCount, fold(dup + dup).last.length], [1, 1]); // the same block written twice

  const lab = L.toolLabel;
  assert.equal(lab('Bash', { command: 'a\nb' }), 'Bash: a'); // first line only
  assert.equal(lab('Read', { file_path: '/a/b/c.txt' }), 'Read: c.txt'); // a path keeps its last segment
  assert.equal(lab('Bash', { description: '', command: 'x' }), 'Bash: x'); // first non-empty key
  assert.equal(lab('Bash', { command: 'x', description: 'y' }), 'Bash: y'); // BRIEF_KEYS order
  assert.equal(lab('Grep', { pattern: 'p', file_path: '/f/g' }), 'Grep: g');
  assert.equal(lab('WebFetch', { url: 'https://x', prompt: 'x' }), 'WebFetch: https://x');
  assert.equal(lab('WebSearch', { query: 'q' }), 'WebSearch: q');
  assert.equal(lab('Skill', { skill: 'k' }), 'Skill: k');
  assert.equal(lab('SendMessage', { to: 'main', message: 'x' }), 'SendMessage: main');
  assert.equal(lab('ToolSearch', {}), 'ToolSearch');
  assert.equal(lab('Foo', { n: 1, command: 5 }), 'Foo'); // only strings count
  assert.equal(lab('Foo', undefined), 'Foo');
  assert.ok(lab('Bash', { command: 'y'.repeat(5000) }).length <= 200);
});

test('2 case 4: status table', () => {
  const open = DONE.split('\n').slice(0, -3).join('\n') + '\n'; // cut after the tool_use of the Bash call: open call
  const st = (a, o) => { const r = one(a, o); return [r.status, r.endReason]; };
  // running: unfinished, a call is open. An open call keeps it running however old the file is.
  const old = { ...agent('a1', {}, open), mtimeMs: 1 };
  assert.equal(fold(open).lastAt, Date.parse('2026-10-31T00:48:50.074Z'));
  assert.deepEqual(st(old), ['running', null]);
  assert.deepEqual(st(agent('a1', {}, aLine(1, { stop: 'tool_use', content: [use('c1', 'Bash')] }))), ['running', null]);
  // running: the API request is in flight, the last record is a tool_result
  assert.deepEqual(st(agent('a1', {}, STOPPED)), ['running', null]);
  // done
  assert.deepEqual(st(agent('a9634a6526b05da5f', fa('observed-done-bash.meta.json'), DONE)), ['done', null]);
  assert.deepEqual(st(agent('a9634a6526b05da5f', fa('observed-done-bash.meta.json'), DONE), { ownerAlive: false }), ['done', null]); // finished, owner gone
  // idle: UNVERIFIED, no idle agent exists in the files; an unfinished meta with a final end_turn record
  assert.deepEqual(st(agent('a1', {}, DONE)), ['idle', null]);
  assert.deepEqual(st(agent('a1', {}, DONE + uLine(99))), ['running', null]); // a new message arrived after the end_turn
  assert.deepEqual(st(agent('a1', {}, DONE.split('\n').slice(0, -2).join('\n') + '\n' + call(99, 'c9', 'Bash', {}))), ['running', null]);
  // an old call that never got its result keeps the agent running, though the last message ended its turn
  assert.deepEqual(st(agent('a1', {}, call(1, 'c1', 'Bash', {}) + aLine(2, { id: 'm2', stop: 'end_turn' }))), ['running', null]);
  assert.deepEqual(st(agent('a1', {}, call(1, 'c1', 'Bash', {}) + uLine(2, [['c1', false]]) + aLine(3, { id: 'm2', stop: 'end_turn' }))), ['idle', null]);
  // killed: stoppedByUser, even with a live owner
  assert.deepEqual(st(agent('a1', fa('observed-stoppedByUser.meta.json'), STOPPED)), ['killed', 'stoppedByUser']);
  // killed: unfinished and the Claude process is gone
  assert.deepEqual(st(agent('a1', {}, open), { ownerAlive: false }), ['killed', 'owner gone']);
  assert.deepEqual(st(agent('a1', {}, ''), { ownerAlive: false }), ['killed', 'owner gone']);
  // killed: the main loop got a killed or stopped notice (3 real agents have this and no stoppedByUser)
  const main = fold(NOTICES);
  const m = build([agent('ab376696604860a37', fa('observed-killed-notice.meta.json')), agent('agent-ad16dfa7887a564a0', fa('observed-stopped.meta.json'), STOPPED)], { main });
  assert.deepEqual(m.agents.map((a) => [a.id, a.status, a.endReason]), [
    ['ab376696604860a37', 'killed', 'task-notification killed'], ['ad16dfa7887a564a0', 'killed', 'task-notification stopped']]);
  // failed: UNVERIFIED, no failed agent exists in the files; the same notice with status failed
  const failed = fold(NOTICES.replace('<status>killed</status>', '<status>failed</status>'));
  assert.deepEqual(one(agent('ab376696604860a37', fa('observed-killed-notice.meta.json')), { main: failed }).status, 'failed');
  // a notice in a user record with text content works too; completed does nothing
  const asUser = `${JSON.stringify({ type: 'user', timestamp: ts(1), message: { role: 'user', content: JSON.parse(NOTICES.split('\n')[0]).content } })}\n`;
  assert.equal(one(agent('ab376696604860a37', {}), { main: fold(asUser) }).status, 'killed');
  assert.equal(one(agent('ab376696604860a37', {}), { main: fold(asUser.replace('killed', 'completed')) }).status, 'running');
  // a text that only quotes a notice (an assistant message) is no notice
  assert.equal(fold(aLine(1, { content: [{ type: 'text', text: JSON.parse(NOTICES.split('\n')[0]).content }] })).ended.length, 0);
});

test('2 case 5: tree: depth 3, orphan, parent cycle, self parent, sibling order by lane then start', () => {
  const m = (parent, lane, o = {}) => ({ description: lane ? `Lane ${lane}: x` : 'x', ...(parent ? { parentAgentId: parent } : {}), ...o });
  const at = (s) => uLine(s);
  const agents = [
    agent('d', m('c'), at(40)), agent('c', m('b'), at(30)), agent('b', m('a'), at(20)), agent('a', m(null, 1), at(10)),
    agent('z', m(null, null), at(5)), agent('l2late', m(null, 2), at(60)), agent('l2early', m(null, 2), at(50)), agent('l1', m(null, 1), at(70)),
    agent('o', m('gone', null), at(80)),
    agent('x', m('y'), at(90)), agent('y', m('x'), at(91)), agent('s', m('s'), at(92)),
  ];
  const r = build(agents).agents;
  assert.deepEqual(r.map((a) => [a.id, a.depth, a.orphan]), [
    ['a', 0, false], ['b', 1, false], ['c', 2, false], ['d', 3, false], // lane 1 by start: a (10), its chain below it, then l1 (70)
    ['l1', 0, false], ['l2early', 0, false], ['l2late', 0, false], // then lane 2 by start
    ['z', 0, false], // no lane last, by start; o (80) orphan after z (5)
    ['o', 0, true],
    ['x', 0, true], ['y', 1, false], ['s', 0, true], // a cycle breaks at its first member; a self parent is an orphan
  ]);
  assert.equal(r.find((a) => a.id === 'o').parentId, 'gone'); // parentId kept
  assert.equal(r.find((a) => a.id === 'x').parentId, 'y');
  assert.equal(r.length, 12);
  // a row that hangs off a cycle is no orphan; the cycle breaks at one of its own members
  const tail = build([agent('t', m('p', 1), at(1)), agent('p', m('q'), at(100)), agent('q', m('p'), at(101))]).agents;
  assert.deepEqual(tail.map((a) => [a.id, a.depth, a.orphan]), [['p', 0, true], ['t', 1, false], ['q', 1, false]]);
});

test('2 case 6: lane from the description', () => {
  const lane = (description, agentType = 'general-purpose') => { const r = one(agent('a1', { description, agentType })); return [r.lane, r.name, r.description]; };
  assert.deepEqual(lane('Lane 2: fix x'), [2, 'fix x', 'Lane 2: fix x']);
  assert.deepEqual(lane('lane 2:x'), [2, 'x', 'lane 2:x']);
  assert.deepEqual(lane('LANE 10:   y z'), [10, 'y z', 'LANE 10:   y z']);
  assert.deepEqual(lane('fix x'), [null, 'fix x', 'fix x']);
  assert.deepEqual(lane('see Lane 2: x'), [null, 'see Lane 2: x', 'see Lane 2: x']);
  assert.deepEqual(lane('Lane 3:'), [3, 'general-purpose', 'Lane 3:']); // nothing after the prefix: the agent type
  assert.deepEqual(lane('', ''), [null, 'a1', '']); // nothing at all: the id
  assert.equal(one(agent('agent-a1', { description: 'x' })).id, 'a1'); // the file name prefix is dropped
  assert.equal(one(agent('a1', { description: 'x', agentType: 'Explore' })).kind, 'Explore');
});

test('2 case 7: startedAt is the first record, never the file birth; a done row keeps it', () => {
  const done = agent('a9634a6526b05da5f', fa('observed-done-bash.meta.json'), DONE, 5);
  const r = one(done);
  assert.equal(r.startedAt, Date.parse('2026-10-31T00:48:47.930Z'));
  assert.equal(r.endedAt, Date.parse('2026-10-31T00:49:04.884Z')); // the last record
  assert.equal(r.lastActivityAt, r.endedAt);
  assert.equal(one({ ...done, mtimeMs: 123456789 }).startedAt, r.startedAt);
  const run = one(agent('a1', {}, uLine(5) + uLine(9)));
  assert.deepEqual([run.startedAt, run.endedAt, run.lastActivityAt], [T0 + 5000, null, T0 + 9000]);
  assert.equal(one(agent('a1', {}, '', 777)).startedAt, 777); // an empty file: the only time known
});

test('2 case 8: sentToMain only for SendMessage with to main', () => {
  assert.equal(one(agent('a1', {}, WT)).sentToMain, true);
  assert.equal(one(agent('a1', {}, DONE)).sentToMain, false);
  assert.equal(one(agent('a1', {}, call(1, 'c1', 'SendMessage', { to: 'a2c', message: 'x' }))).sentToMain, false);
  assert.equal(one(agent('a1', {}, call(1, 'c1', 'Bash', { to: 'main' }))).sentToMain, false);
  assert.equal(one(agent('a1', {}, call(1, 'c1', 'SendMessage', { to: 'main' }))).sentToMain, true);
});

test('2 case 9: reportWords counts the last text-only assistant record', () => {
  const fin = { stop: 'end_turn' };
  const done = (text) => one(agent('a1', { finished: true }, text));
  assert.equal(done(DONE).reportWords, 1);
  assert.equal(done(aLine(1, { content: [{ type: 'text', text: 'x x x x' }], ...fin })).reportWords, 4);
  assert.equal(done(aLine(1, { content: [{ type: 'text', text: ' x\nx  x ' }], ...fin })).reportWords, 3);
  // a text next to a tool_use is not the report
  const mixed = aLine(1, { id: 'm1', content: [{ type: 'text', text: 'x x' }], ...fin }) + aLine(2, { id: 'm2', content: [{ type: 'text', text: 'x x x x x' }, use('c1', 'Bash')], stop: 'tool_use' });
  assert.equal(done(mixed).reportWords, 2);
  assert.equal(done(aLine(1, { content: [{ type: 'thinking', thinking: 'x' }] })).reportWords, null);
  assert.equal(one(agent('a1', {}, aLine(1, { content: [{ type: 'text', text: 'x x' }], ...fin }))).reportWords, null); // idle, not over
});

test('2 case 10: worktree: record 1 cwd differs from the session cwd', () => {
  const wt = one(agent('a17e4827b506d7c5c', fa('observed-worktree-sendmain.meta.json'), WT), { session: { ...SESSION, cwd: '/Users/example/dev/exampleapp' } });
  assert.deepEqual([wt.worktree, wt.branch, wt.cwd], [true, 'worktree-agent-a17e4827b506d7c5c', '/Users/example/dev/exampleapp/.claude/worktrees/agent-a17e4827b506d7c5c']);
  const sameCwd = one(agent('a1', {}, DONE), { session: { ...SESSION, cwd: '/Users/example/dev/exampleapp' } });
  assert.deepEqual([sameCwd.worktree, sameCwd.branch], [false, 'master']);
  // a plain subdirectory is no worktree (11 of the 12 real agents with another cwd are in src-tauri/src)
  assert.equal(one(agent('a1', {}, uLine(1).replace('"/w"', '"/w/src-tauri/src"'))).worktree, false);
  assert.equal(one(agent('a1', {}, uLine(1).replace('"/w"', '"/w/.claude/worktrees/n"'))).worktree, true);
  assert.equal(one(agent('a1', {}, uLine(1).replace('"/w"', '"/elsewhere"'))).worktree, true);
  assert.equal(one(agent('a1', {}, uLine(1).replace('"/w"', '"/elsewhere"'))).branch, 'b'); // not under .claude/worktrees: keeps gitBranch
  assert.equal(one(agent('a1', { worktreeCleanlyRemoved: true }, uLine(1).replace('"/w"', '"/w/sub"'))).worktree, true);
  assert.equal(one(agent('a1', {}, '')).worktree, false);
  // the session cwd falls back to the first record of the main file
  assert.equal(one(agent('a1', {}, uLine(1).replace('"/w"', '"/other"')), { session: { ...SESSION, cwd: '' }, main: fold(uLine(1)) }).worktree, true);
});

test('2 flash: a failed call sets flashAt to its result time; a later good call keeps it; main and agent rows carry it', () => {
  const text = call(1, 'c1', 'Bash', { command: 'x' }) + uLine(2, [['c1', true]]) + call(3, 'c2', 'Bash', { command: 'x' }) + uLine(4, [['c2', false]]);
  assert.equal(fold(call(1, 'c1', 'Bash', { command: 'x' }) + uLine(2, [['c1', false]])).flashAt, null);
  assert.equal(fold(text).flashAt, T0 + 2000);
  assert.equal(build([], { main: fold(text) }).main.flashAt, T0 + 2000);
  assert.equal(build([]).main.flashAt, null);
  // running agent: the failure only; the plugin also flashes a subagent's turn end (register.tsx:427): idle and ended rows take
  // the later of the failure and the last record
  const run = text + call(5, 'c3', 'Bash', { command: 'x' });
  assert.equal(one(agent('a1', {}, run)).flashAt, T0 + 2000);
  assert.equal(one(agent('a1', {}, call(1, 'c1', 'Bash', { command: 'x' }))).flashAt, null);
  const idle = text + aLine(6, { stop: 'end_turn' });
  assert.equal(one(agent('a1', {}, idle)).status, 'idle');
  assert.equal(one(agent('a1', {}, idle)).flashAt, T0 + 6000);
  assert.equal(one(agent('a1', { finished: true }, idle)).flashAt, T0 + 6000);
});

test('2 flash: stampFlashes starts a fresh flash when a scan first sees it, keeps that start, and never flashes an old event', () => {
  const memo = new Map();
  const model = (mainAt, a1At) => ({ main: { flashAt: mainAt }, agents: [{ id: 'a1', flashAt: a1At }, { id: 'a2', flashAt: null }] });
  const at = (m) => [m.main.flashAt, ...m.agents.map((a) => a.flashAt)];
  // first scan at 100000: main failed 400 ms ago (fresh: starts now), a1 ended 9 s ago (old: keeps its time, so it does not flash)
  assert.deepEqual(at(L.stampFlashes(memo, 't1', model(99600, 91000), 100000)), [100000, 91000, null]);
  // the next scan: the same events keep their start
  assert.deepEqual(at(L.stampFlashes(memo, 't1', model(99600, 91000), 101500)), [100000, 91000, null]);
  // a new event of a1, seen 2 s late, starts at the scan; another session has its own keys
  assert.deepEqual(at(L.stampFlashes(memo, 't1', model(99600, 101000), 103000)), [100000, 103000, null]);
  assert.deepEqual(at(L.stampFlashes(memo, 't2', model(97000, null), 103000)), [97000, null, null]);
  assert.deepEqual(at(L.stampFlashes(memo, 't2', model(99600, null), 103000)), [103000, null, null]);
  assert.equal(L.FRESH_MS, 5000);
});

test('2 case 11: folding in chunks equals folding at once, also inside a line and inside a multi-byte character', () => {
  const text = WT.replace('"text":"x"', '"text":"xé😀"').replace(/"command":"x"/, '"command":"é😀"');
  assert.ok(text.includes('é😀'));
  const whole = fold(text);
  const feed = (cuts) => { let s = null; let prev = 0; for (const c of [...cuts, text.length]) { s = fold(text.slice(prev, c), s); prev = c; } return s; };
  const cuts = Array.from({ length: 20 }, (_, i) => Math.floor(((i + 1) * text.length) / 21));
  for (const c of cuts) assert.deepEqual(feed([c]), whole, `cut at ${c}`);
  assert.deepEqual(feed(cuts), whole);
  const emoji = text.indexOf('😀');
  for (const c of [emoji, emoji + 1, emoji + 2, text.indexOf('é'), text.indexOf('é') + 1]) assert.deepEqual(feed([c]), whole, `cut at ${c}`);
  assert.deepEqual(feed(Array.from({ length: 200 }, (_, i) => i * 3 + 1)), whole); // many small chunks
  assert.equal(whole.carry, '');
  // no trailing newline: the last line waits, and the next chunk completes it
  const noNl = text.replace(/\n$/, '');
  const half = fold(noNl);
  assert.ok(half.carry.length > 0);
  assert.deepEqual(fold('\n', half), whole);
  // a fold leaves its argument as it was
  const before = JSON.stringify(half);
  fold('x\n', half);
  assert.equal(JSON.stringify(half), before);
});

test('2 case 12: bad lines, blobs and an empty file do not throw', () => {
  for (const t of ['', null, undefined, 'garbage', '{\n', '[1,2]\n', 'null\n', '"s"\n', '123\n', '{"type":"assistant"}\n', '{"type":"assistant","message":null}\n',
    '{"type":"assistant","message":{"content":"str","usage":5,"id":"m"}}\n', '{"type":"user","message":{"content":[null,1,{"type":"tool_result"}]}}\n',
    '{"type":"assistant","message":{"id":"m","usage":{"cache_creation":5,"input_tokens":"x"},"content":[{"type":"tool_use"},{"type":"tool_use","id":"c","name":null}]}}\n',
    '{"type":"queue-operation","content":5}\n', '{"type":"user","message":{"content":"<task-notification>"}}\n', '\n\n\n']) {
    const s = fold(t);
    assert.ok(Number.isFinite(s.tokens), String(t));
  }
  assert.deepEqual(fold('', fold(null)), fold(undefined));
  // a blob line is not parsed and not kept, also when it comes in pieces
  const blob = `{"type":"api-request-blob","timestamp":"${ts(500)}","x":"${'y'.repeat(100000)}"}`;
  let s = fold(uLine(3) + blob.slice(0, 50000));
  assert.deepEqual([s.carry, s.skip, s.lastAt], ['', true, T0 + 3000]);
  s = fold(blob.slice(50000) + '\n' + uLine(4), s);
  assert.deepEqual([s.carry, s.skip, s.lastAt], ['', false, T0 + 4000]);
  assert.deepEqual(fold(uLine(3) + blob + '\n' + uLine(4)), s);
  assert.equal(fold(uLine(3) + blob + '\n').lastAt, T0 + 3000); // the blob timestamp is never read
  // a short piece of a blob prefix waits in the carry until it is clear what the line is
  assert.deepEqual(fold('{"type":"api-req').carry, '{"type":"api-req');
  assert.deepEqual(fold(blob.slice(0, 30)).skip, true);
  // the model builder
  const bad = [agent('a1', 'not json'), agent('a2', ''), agent('a3', 'null'), agent('a4', '[]'), agent('a5', '"x"'), { id: 'a6', metaText: undefined }, null, { metaText: '{}' },
    { id: 'a7', metaText: '{}', state: null }, { id: 'a8', metaText: '{}', state: { calls: 5 } }, agent('a9', {})].filter((a) => a !== null);
  const r = build(bad).agents.map((a) => a.id);
  assert.ok(r.includes('a7') && r.includes('a9') && !r.includes('a1') && !r.includes('a2'));
  assert.deepEqual(L.buildSessionModel().agents, []);
  assert.deepEqual(L.buildSessionModel({ session: null, agents: null, main: 5 }).agents, []);
});

test('2 contract: the exact AgentRow and MainRow field names the view lane reads', () => {
  const m = build([agent('a9634a6526b05da5f', fa('observed-done-bash.meta.json'), DONE)], { main: fold(WT) });
  assert.deepEqual(Object.keys(m).sort(), ['agents', 'key', 'main', 'sessionId', 'terminal']);
  assert.deepEqual([m.key, m.terminal, m.sessionId], ['t3', 't3', SID]);
  assert.deepEqual(Object.keys(m.agents[0]).sort(), ['branch', 'cached', 'current', 'cwd', 'depth', 'description', 'effort', 'endReason', 'endedAt', 'failCount', 'flashAt', 'id',
    'isStar', 'kind', 'lane', 'last', 'lastActivityAt', 'lastApiAt', 'model', 'modelId', 'name', 'orphan', 'parentId', 'past', 'reportWords', 'route', 'sentToMain',
    'sessionId', 'startedAt', 'status', 'toolCount', 'toolUseId', 'tokens', 'ttlGuess', 'ttlMs', 'ttlTier', 'turnMs', 'turnStartedAt', 'worktree'].sort());
  const a = m.agents[0];
  assert.deepEqual([a.id, a.sessionId, a.parentId, a.toolUseId, a.depth, a.orphan, a.model, a.modelId, a.effort, a.isStar, a.route, a.past],
    ['a9634a6526b05da5f', SID, 'adad03763aa480112', 'toolu_01TQm2a4S7fnFDSEDzY8FMGA', 0, true, 'haiku', 'claude-haiku-5-5', null, false, null, false]);
  assert.deepEqual(Object.keys(m.main).sort(), ['branch', 'cached', 'current', 'cwd', 'failCount', 'flashAt', 'last', 'lastApiAt', 'model', 'name', 'sessionId', 'startedAt', 'status',
    'toolCount', 'tokens', 'ttlGuess', 'ttlMs', 'ttlTier', 'turnMs', 'turnStartedAt'].sort());
  assert.deepEqual([m.main.name, m.main.status, m.main.model, m.main.tokens, m.main.toolCount, m.main.ttlTier, m.main.branch],
    ['n', 'busy', 'claude-haiku-5-5', 46011, 3, '5m', 'master']);
  // model: the routed alias from meta, else the id from the last assistant record, else null
  assert.deepEqual([one(agent('a1', { model: 'opus' }, DONE)).model, one(agent('a1', {}, DONE)).model, one(agent('a1', {}, '')).model], ['opus', 'claude-haiku-5-5', null]);
  assert.equal(one(agent('a1', {}, aLine(1, { model: '<synthetic>' }))).modelId, null);
  assert.equal(JSON.stringify(m), JSON.stringify(JSON.parse(JSON.stringify(m)))); // plain JSON
});

// ---- Turn time (bead ss-3in.38): the rule is in the comment above foldLine in logic.js ----

const MAINTURNS = fa('synthetic-main-turns.jsonl'); // real record shapes (turnPosition, origin), no text: 3 main turns, the last one open
const at = (iso) => Date.parse(iso);
// A user record that is not a prompt: isMeta, an origin, an interrupt text.
const xLine = (sec, content, o = {}) => `${JSON.stringify({ type: 'user', timestamp: ts(sec), cwd: '/w', message: { role: 'user', content }, ...o })}\n`;
const turn = (text) => { const s = fold(text); return [s.turnAt === null ? null : (s.turnAt - T0) / 1000, s.turnMs]; };

test('3 turn: real transcripts give the turn start and the finished turn time', () => {
  // done agent: prompt 00:48:47.930, end_turn 00:49:04.884
  const done = one(agent('a9634a6526b05da5f', fa('observed-done-bash.meta.json'), DONE));
  assert.deepEqual([done.status, done.turnStartedAt, done.turnMs], ['done', null, at('2026-10-31T00:49:04.884Z') - at('2026-10-31T00:48:47.930Z')]);
  assert.equal(done.turnMs, 16954);
  assert.equal(one(agent('a17e4827b506d7c5c', fa('observed-worktree-sendmain.meta.json'), WT)).turnMs, 16471);
  // an agent that is still running: the open turn starts at the prompt, nothing finished yet
  const running = one(agent('ad16dfa7887a564a0', fa('observed-stopped.meta.json'), STOPPED));
  assert.deepEqual([running.status, running.turnStartedAt, running.turnMs], ['running', at('2026-10-31T00:45:15.894Z'), 0]);
  // the same file after a stop by the user: no running turn, the open turn counts up to the last record
  const stopped = one(agent('ad16dfa7887a564a0', fa('observed-stoppedByUser.meta.json'), STOPPED));
  assert.deepEqual([stopped.status, stopped.turnStartedAt, stopped.turnMs], ['killed', null, at('2026-10-31T00:45:34.805Z') - at('2026-10-31T00:45:15.894Z')]);
});

test('3 turn: main turn start and total time from a main transcript with turnPosition records', () => {
  const m = build([], { main: fold(MAINTURNS) }).main;
  const t0 = at('2026-10-31T00:50:00.000Z');
  assert.deepEqual([m.turnStartedAt, m.turnMs], [t0 + 120000, 5000]); // turn 0: 4 s, notification turn: 1 s, prompt at 120 s still open
  assert.deepEqual([build([], { main: fold(MAINTURNS.split('\n').slice(0, 4).join('\n') + '\n') }).main].map((x) => [x.turnStartedAt, x.turnMs]), [[null, 4000]]);
  assert.deepEqual([build([]).main.turnStartedAt, build([]).main.turnMs], [null, 0]); // no main file yet
});

test('3 turn: the rule on small cases', () => {
  const end = (sec, id = 'm') => aLine(sec, { id, stop: 'end_turn' });
  const tool = (sec, id = 'm') => call(sec, id, 'Bash', { command: 'x' });
  // one turn: the start is the prompt, the end is the end_turn record
  assert.deepEqual(turn(uLine(0) + end(3)), [null, 3000]);
  // an unfinished message (stop_reason null) and a tool call keep the turn open
  assert.deepEqual(turn(uLine(0) + aLine(1) + tool(2, 'c1')), [0, 0]);
  // a tool_result and a meta record without origin (a skill body) are inside the turn
  assert.deepEqual(turn(uLine(0) + tool(1, 'c1') + uLine(2, [['c1']]) + xLine(3, 'x', { isMeta: true }) + end(5)), [null, 5000]);
  // two turns add up; a message with an origin after end_turn (a peer or coordinator message) starts the second one
  assert.deepEqual(turn(uLine(0) + end(2) + xLine(10, 'x', { isMeta: true, origin: { kind: 'peer' } }) + tool(11, 'c2')), [10, 2000]);
  assert.deepEqual(turn(uLine(0) + end(2) + xLine(10, 'x', { isMeta: true, origin: { kind: 'peer' } }) + end(15, 'm2')), [null, 7000]);
  // several user records before the first assistant record: the last one is the start (a command that never reached the model)
  assert.deepEqual(turn(uLine(0) + uLine(5) + end(6)), [null, 1000]);
  // an interrupt record ends the turn, the next prompt starts a new one
  assert.deepEqual(turn(uLine(0) + tool(1, 'c1') + xLine(4, [{ type: 'text', text: '[Request interrupted by user for tool use]' }])), [null, 4000]);
  assert.deepEqual(turn(uLine(0) + tool(1, 'c1') + xLine(4, '[Request interrupted by user]') + uLine(10) + tool(11, 'c2')), [10, 4000]);
  assert.deepEqual(turn(uLine(0) + xLine(4, '[Request interrupted by user]')), [null, 0]); // interrupted before any answer: no time
  // the same message written twice, or an assistant record outside a turn, adds nothing
  assert.deepEqual(turn(uLine(0) + end(2) + end(2)), [null, 2000]);
  assert.deepEqual(turn(end(5)), [null, 0]);
  // a record without a timestamp is skipped
  assert.deepEqual(turn(uLine(0) + `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'x' } })}\n` + end(2)), [null, 2000]);
});

test('3 turn: agent row, running agent in its second turn and an agent that ended inside a turn', () => {
  const two = uLine(0) + aLine(2, { id: 'm1', stop: 'end_turn' }) + xLine(100, 'x', { isMeta: true, origin: { kind: 'coordinator' } }) + call(101, 'c1', 'Bash', { command: 'x' });
  const run = one(agent('a1', {}, two));
  assert.deepEqual([run.status, run.turnStartedAt - T0, run.turnMs], ['running', 100000, 2000]);
  // idle: the turn is closed, so no running turn; the time is the finished turn
  const idle = one(agent('a1', {}, uLine(0) + aLine(2, { id: 'm1', stop: 'end_turn' })));
  assert.deepEqual([idle.status, idle.turnStartedAt, idle.turnMs], ['idle', null, 2000]);
  // owner gone inside the turn: the open turn counts up to the last record
  const gone = one(agent('a1', {}, two), { ownerAlive: false });
  assert.deepEqual([gone.status, gone.turnStartedAt, gone.turnMs], ['killed', null, 2000 + 1000]);
  // no transcript yet: a running agent starts its turn at its start
  const none = one(agent('a1', {}, '', 7000));
  assert.deepEqual([none.status, none.turnStartedAt, none.turnMs], ['running', 7000, 0]);
});

test('3 turn: folding in chunks equals folding at once, also across turns', () => {
  const text = uLine(0) + call(1, 'c1', 'Bash', { command: 'x' }) + uLine(2, [['c1']]) + aLine(3, { id: 'm2', stop: 'end_turn' })
    + xLine(10, '[Request interrupted by user]') + MAINTURNS;
  const whole = fold(text);
  for (const c of Array.from({ length: 40 }, (_, i) => Math.floor(((i + 1) * text.length) / 41))) assert.deepEqual(fold(text.slice(c), fold(text.slice(0, c))), whole, `cut at ${c}`);
  assert.deepEqual([whole.turnMs, whole.turnAt - at('2026-10-31T00:50:00.000Z')], [3000 + 5000, 120000]);
});

// --- Board data 3: retention R1-R5. Pure: no clock inside, the tests pass one.
const MIN = 60000;
const rrow = (id, status, o = {}) => ({ id, sessionId: 's1', status, endReason: null, parentId: null, lastActivityAt: 1000, startedAt: 0, depth: 0, orphan: false, past: false, ...o });
const rmodel = (terminal, sessionId, rows, o = {}) => ({ key: terminal, terminal, sessionId, main: {}, agents: rows.map((r) => ({ ...r, sessionId })), partial: false, error: null, ...o });
const ids = (r, t) => r.sessions[t].agents.map((a) => `${a.sessionId}/${a.id}${a.past ? ' past' : ''}`);

test('R1: ended agents stay with no age limit, running agents too, and nothing in logic.js has a 60 s limit', () => {
  const m = rmodel('t1', 's1', [rrow('a', 'done'), rrow('b', 'failed'), rrow('c', 'killed'), rrow('d', 'running'), rrow('e', 'idle')]);
  for (const now of [1000 + 35 * MIN, 1000 + 3 * 24 * 60 * MIN]) {
    const r = L.applyRetention({ models: { t1: m }, now });
    assert.deepEqual(ids(r, 't1'), ['s1/a', 's1/b', 's1/c', 's1/d', 's1/e']);
  }
  assert.equal(L.DONE_KEEP_MS, undefined);
  assert.equal(L.parseSubagents, undefined);
  assert.equal(readFileSync(fileURLToPath(new URL('./logic.js', import.meta.url)), 'utf8').match(/\b60000\b/), null);
});

test('R2: clearEnded marks ended agents only, current and past sessions, and does not change its input', () => {
  const state = {
    models: { t1: rmodel('t1', 's2', [rrow('a', 'done'), rrow('b', 'running'), rrow('c', 'idle'), rrow('d', 'killed')]) },
    pastModels: { s1: rmodel('t1', 's1', [rrow('p', 'done'), rrow('q', 'failed')]) },
    cleared: {}, past: { t1: [{ sessionId: 's1', cwd: '/x', projectDir: '-x', endedAt: 5 }] }, terminals: ['t1'],
  };
  const before = JSON.stringify(state);
  const next = L.clearEnded(state, 't1', 9000);
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual(next.cleared, { 's2/a': 9000, 's2/d': 9000, 's1/p': 9000, 's1/q': 9000 });
  assert.deepEqual(next.past, {}); // R5: nothing of the past session shows any more
  const r = L.applyRetention({ ...state, ...next });
  assert.deepEqual(ids(r, 't1'), ['s2/b', 's2/c']);
});

test('R2: a cleared agent shows again when it runs or idles, or has activity after the clear', () => {
  const cleared = { 's1/a': 5000, 's1/b': 5000, 's1/c': 5000, 's1/d': 5000 };
  const m = rmodel('t1', 's1', [rrow('a', 'running', { lastActivityAt: 1 }), rrow('b', 'idle', { lastActivityAt: 1 }),
    rrow('c', 'done', { lastActivityAt: 5001 }), rrow('d', 'done', { lastActivityAt: 5000 })]);
  assert.deepEqual(ids(L.applyRetention({ models: { t1: m }, cleared }), 't1'), ['s1/a', 's1/b', 's1/c']);
});

test('R2: clear only touches the terminal asked', () => {
  const state = { models: { t1: rmodel('t1', 's1', [rrow('a', 'done')]), t2: rmodel('t2', 's9', [rrow('z', 'done')]) }, cleared: {}, past: {} };
  assert.deepEqual(L.clearEnded(state, 't2', 7).cleared, { 's9/z': 7 });
});

test('R3: a new sessionId with the same pid is a /clear: the old session becomes past; a new pid or a first scan is not', () => {
  const l = (terminal, pid, sessionId) => ({ terminal, pid, sessionId, cwd: '/w', projectDir: '-w' });
  const prev = L.linkMemo([l('t1', 10, 'old'), l('t2', 20, 'x')]);
  const r = L.rollPast({ prev, links: [l('t1', 10, 'new'), l('t2', 21, 'y')], past: {}, now: 77 });
  assert.deepEqual(r, { t1: [{ sessionId: 'old', cwd: '/w', projectDir: '-w', endedAt: 77 }] });
  assert.deepEqual(L.rollPast({ prev: {}, links: [l('t1', 10, 'new')], past: {}, now: 1 }), {});
  assert.deepEqual(L.rollPast({ prev: L.linkMemo([l('t1', 10, 'new')]), links: [l('t1', 10, 'new')], past: r, now: 99 }), r);
  assert.deepEqual(L.rollPast({ prev, links: [l('t1', 10, 'new')], past: r, now: 99 }), r); // the other copy wrote it already
});

test('R3: past rows come back as past: true with ended agents only; running and idle agents of the old session are dropped', () => {
  const past = { t1: [{ sessionId: 's1', cwd: '/w', projectDir: '-w', endedAt: 5 }] };
  const old = rmodel('t1', 's1', [rrow('root', 'running'), rrow('kid', 'done', { parentId: 'root', depth: 1 }), rrow('i', 'idle'), rrow('f', 'failed'), rrow('k', 'killed')]);
  const r = L.applyRetention({ models: { t1: rmodel('t1', 's2', [rrow('n', 'running')]) }, pastModels: { s1: old }, past, cleared: {}, terminals: ['t1'] });
  assert.deepEqual(ids(r, 't1'), ['s2/n', 's1/f past', 's1/k past', 's1/kid past']);
  const kid = r.sessions.t1.agents.find((a) => a.id === 'kid');
  assert.deepEqual([kid.depth, kid.orphan], [0, true]); // its parent was dropped
  assert.equal(r.sessions.t1.agents[0].past, false);
  assert.deepEqual(r.past, past);
});

test('R3: a session that is current again (resume) leaves past', () => {
  const past = { t1: [{ sessionId: 's1', cwd: '/w', projectDir: '-w', endedAt: 5 }] };
  const r = L.applyRetention({ models: { t1: rmodel('t1', 's1', [rrow('a', 'done')]) }, past, pastModels: {} });
  assert.deepEqual(r.past, {});
  assert.deepEqual(ids(r, 't1'), ['s1/a']);
});

test('R4: a terminal without a live session loses its past; a live terminal not read yet keeps it', () => {
  const e = (sessionId) => ({ sessionId, cwd: '/w', projectDir: '-w', endedAt: 1 });
  const past = { gone: [e('a')], wait: [e('b')], here: [e('c')] };
  const r = L.applyRetention({ models: { here: rmodel('here', 's9', []) }, past, terminals: ['here', 'wait'] });
  assert.deepEqual(Object.keys(r.past).sort(), ['here', 'wait']);
  assert.deepEqual(Object.keys(L.applyRetention({ models: {}, past }).past), []);
});

test('R5: a complete past session with every agent cleared leaves past; a partial or not yet read one stays', () => {
  const e = (sessionId) => ({ sessionId, cwd: '/w', projectDir: '-w', endedAt: 1 });
  const past = { t1: [e('s1'), e('s2'), e('s3'), e('s4')] };
  const pastModels = {
    s1: rmodel('t1', 's1', [rrow('a', 'done')]), // all cleared
    s2: rmodel('t1', 's2', [rrow('a', 'done')], { partial: true }), // not complete: stays
    s3: rmodel('t1', 's3', [rrow('r', 'running')]), // only a dropped agent: nothing to show
    // s4: not read yet
  };
  const r = L.applyRetention({ models: { t1: rmodel('t1', 's9', []) }, pastModels, past, cleared: { 's1/a': 5000, 's2/a': 5000 } });
  assert.deepEqual(r.past.t1.map((x) => x.sessionId), ['s2', 's4']);
});

test('caps: cleared keeps the newest 500, past keeps 5 per terminal', () => {
  const cleared = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`s/${i}`, i + 1]));
  const r = L.applyRetention({ models: {}, cleared });
  assert.equal(Object.keys(r.cleared).length, 500);
  assert.ok(r.cleared['s/599'] && !r.cleared['s/99'] && r.cleared['s/100']);
  const l = (sessionId) => ({ terminal: 't1', pid: 1, sessionId, cwd: '/w', projectDir: '-w' });
  let past = {};
  for (let i = 0; i < 8; i++) past = L.rollPast({ prev: L.linkMemo([l(`s${i}`)]), links: [l(`s${i + 1}`)], past, now: i });
  assert.deepEqual(past.t1.map((x) => x.sessionId), ['s7', 's6', 's5', 's4', 's3']);
  const e = past.t1;
  const big = L.applyRetention({ models: { t1: rmodel('t1', 'z', []) }, past: { t1: [...e, ...e] } });
  assert.equal(big.past.t1.length, 5);
});

// ---- ss-3in.22: routing records join ----
const rec = (o) => JSON.stringify({ v: 1, at: 1, sessionId: 's', toolUseId: 'toolu_a', subagentType: 'general-purpose', model: 'haiku', star: true, reason: 'jev haiku at 0.93', ...o });
const rrows = () => [{ id: '1', toolUseId: 'toolu_a', isStar: false, route: null }, { id: '2', toolUseId: 'toolu_b', isStar: false, route: null }];

test('routes: join by toolUseId, star and reason shown; the other row stays', () => {
  const [a, b] = L.joinRoutes(rrows(), rec());
  assert.deepEqual([a.isStar, a.route, b.isStar, b.route], [true, 'jev haiku at 0.93', false, null]);
});
test('routes: a named-model record has star false and no reason', () => {
  const [a] = L.joinRoutes(rrows(), rec({ star: false, reason: null, model: null }));
  assert.deepEqual([a.isStar, a.route], [false, null]);
});
test('routes: missing file or empty text leaves the rows unchanged', () => {
  const r = rrows();
  for (const t of [undefined, null, '', '\n\n']) assert.strictEqual(L.joinRoutes(r, t), r);
});
test('routes: a malformed line and an unknown v are skipped, the good lines still join', () => {
  const text = ['{nope', rec({ v: 2, toolUseId: 'toolu_a' }), rec({ toolUseId: 'toolu_b', reason: 'haiku, jev: timeout' })].join('\n');
  const [a, b] = L.joinRoutes(rrows(), text);
  assert.deepEqual([a.isStar, b.isStar, b.route], [false, true, 'haiku, jev: timeout']);
});
test('routes: the last line of a duplicate toolUseId wins', () => {
  const [a] = L.joinRoutes(rrows(), [rec(), rec({ star: false, reason: 'inherit, jev: no key' })].join('\n'));
  assert.deepEqual([a.isStar, a.route], [false, 'inherit, jev: no key']);
});
test('routes: a row without toolUseId never joins', () => {
  const [a] = L.joinRoutes([{ id: '1', toolUseId: null, isStar: false, route: null }], rec({ toolUseId: '' }));
  assert.deepEqual([a.isStar, a.route], [false, null]);
});
