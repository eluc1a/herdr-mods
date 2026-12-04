import test from 'node:test';
import assert from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, utimesSync, statSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import * as S from './scan.js';

// ---- utf8Len, planner, applyRead (pure) ----

test('utf8Len equals the byte length for 1, 2, 3 and 4 byte characters', () => {
  for (const s of ['', 'abc\n', 'é', 'ü€x', '日本語', '😀 ok', 'a😀é€\n']) assert.equal(S.utf8Len(s), Buffer.byteLength(s), s);
});

const f = (path, size, o = {}) => ({ path, size, mtimeMs: 1, rank: 0, ...o });

test('planner: a new file reads from 0, a known file only the new range, an unchanged file nothing', () => {
  const cache = { '/b': { offset: 100, seen: 100 }, '/c': { offset: 50, seen: 50 } };
  const p = S.planReads({ files: [f('/a', 40), f('/b', 160), f('/c', 50), f('/z', 0)], cache, budget: 1e6 });
  assert.deepEqual(p.reads, [{ path: '/a', from: 0, len: 40 }, { path: '/b', from: 100, len: 60 }]);
  assert.deepEqual([p.resets, p.partial], [[], false]);
});

test('planner: one chunk per file and pass, the rest is partial', () => {
  const p = S.planReads({ files: [f('/a', 2500)], cache: {}, budget: 1e6, chunk: 1000 });
  assert.deepEqual(p.reads, [{ path: '/a', from: 0, len: 1000 }]);
  assert.equal(p.partial, true);
  const q = S.planReads({ files: [f('/a', 2500)], cache: { '/a': { offset: 2000, seen: 2000 } }, budget: 1e6, chunk: 1000 });
  assert.deepEqual([q.reads[0].from, q.reads[0].len, q.partial], [2000, 500, false]);
});

test('planner: a partial last line is not read again until the file grows', () => {
  // the last read saw 120 bytes, but the line after byte 100 is not complete
  const cache = { '/a': { offset: 100, seen: 120 } };
  assert.deepEqual(S.planReads({ files: [f('/a', 120)], cache, budget: 1e6 }).reads, []);
  assert.deepEqual(S.planReads({ files: [f('/a', 150)], cache, budget: 1e6 }).reads, [{ path: '/a', from: 100, len: 50 }]);
});

test('planner: the byte budget stops the reads and sets partial; lower rank first, then newest', () => {
  const files = [f('/old', 400, { rank: 1, mtimeMs: 1 }), f('/new', 400, { rank: 1, mtimeMs: 9 }), f('/run', 400, { rank: 0, mtimeMs: 0 })];
  const p = S.planReads({ files, cache: {}, budget: 1000 });
  assert.deepEqual(p.reads.map((r) => [r.path, r.len]), [['/run', 400], ['/new', 400], ['/old', 200]]);
  assert.equal(p.partial, true);
  const none = S.planReads({ files, cache: {}, budget: 0 });
  assert.deepEqual([none.reads.length, none.partial], [0, true]);
});

test('planner: a file that shrank is reset and read again from 0', () => {
  const p = S.planReads({ files: [f('/a', 30)], cache: { '/a': { offset: 100, seen: 100 } }, budget: 1e6 });
  assert.deepEqual(p.resets, ['/a']);
  assert.deepEqual(p.reads, [{ path: '/a', from: 0, len: 30 }]);
});

test('applyRead: cuts after the last newline and counts bytes, also with multi-byte characters', () => {
  const body = '{"a":"é€"}\n{"b":"😀"}\n{"c":"par';
  const first = Buffer.byteLength('{"a":"é€"}\n{"b":"😀"}\n');
  const o = S.applyRead(undefined, { from: 0, len: 999 }, { head: 'h', body }, { size: 5000, mtimeMs: 1 });
  assert.equal(o.feed, '{"a":"é€"}\n{"b":"😀"}\n');
  assert.equal(o.entry.offset, first);
  assert.equal(o.entry.seen, 999);
  const o2 = S.applyRead(o.entry, { from: first, len: 10 }, { head: 'h', body: 'xx\n' }, { size: 5000, mtimeMs: 1 });
  assert.equal(o2.entry.offset, first + 3);
});

test('applyRead: a partial last line at the end of the file waits; a line longer than the chunk moves on; a changed head resets', () => {
  const eof = S.applyRead(undefined, { from: 0, len: 10 }, { head: 'h', body: '{"par' }, { size: 10, mtimeMs: 1 });
  assert.deepEqual([eof.feed, eof.entry.offset, eof.entry.seen], ['', 0, 10]);
  const big = S.applyRead(undefined, { from: 0, len: 10 }, { head: 'h', body: '{"xxxxxxxx' }, { size: 99, mtimeMs: 1 });
  assert.deepEqual([big.feed.length, big.entry.offset], [10, 10]);
  assert.deepEqual(S.applyRead({ head: 'h', offset: 5 }, { from: 5, len: 1 }, { head: 'other', body: 'x\n' }, { size: 9 }), { reset: true });
});

test('parseRead and readScript', () => {
  assert.deepEqual(S.parseRead('123 64\nline1\nline2'), { head: '123 64', body: 'line1\nline2' });
  assert.deepEqual(S.parseRead(''), { head: '', body: '' });
  const t = S.readScript("/h/it's/x.jsonl", 99, 500);
  assert.ok(t.includes("'/h/it'\\''s/x.jsonl'") && t.includes('tail -c +100') && t.includes('head -c 500'));
});

test('stat script: one call per target, no find, no -mmin; parse keeps spaces in the path', () => {
  const t = S.statScript([{ main: '/h/p/s1.jsonl', subdir: '/h/p/s1/subagents' }, { main: "/h/q/s2.jsonl", subdir: "/h/q/s2/subagents" }]);
  assert.equal(t.match(/stat -f/g).length, 2);
  assert.ok(!t.includes('find') && !t.includes('-mmin'));
  assert.ok(t.includes("'/h/p/s1/subagents'/agent-*.meta.json"));
  const m = S.parseStat('12 1000 /h/a b/c.jsonl\nbad line\n7 5 /h/d.json');
  assert.deepEqual([...m], [['/h/a b/c.jsonl', { size: 12, mtimeMs: 1e6 }], ['/h/d.json', { size: 7, mtimeMs: 5000 }]]);
});

// ---- The refresh scheduler as a pure state machine ----

// Drives the machine like main.js does: the host runs `run` as a scan of `dur` ms and fires wakes.
function drive(events, { dur = 100, gap = 1000 } = {}) {
  let s = S.newSched();
  const started = [];
  let pending = null; // { at, kind: 'done' | 'wake' }[]
  const timers = [];
  const apply = (r, now) => {
    s = r.s;
    if (r.wake != null) timers.push({ at: now + r.wake, kind: 'wake' });
    if (r.run) { started.push(now); timers.push({ at: now + dur, kind: 'done' }); }
  };
  const queue = events.map((at) => ({ at, kind: 'trigger' }));
  for (;;) {
    const all = [...queue, ...timers].sort((a, b) => a.at - b.at);
    pending = all[0];
    if (!pending) break;
    (queue.includes(pending) ? queue : timers).splice((queue.includes(pending) ? queue : timers).indexOf(pending), 1);
    const fn = { trigger: S.schedTrigger, done: S.schedDone, wake: S.schedWake }[pending.kind];
    apply(fn(s, pending.at, gap), pending.at);
  }
  return { started, s };
}

test('scheduler: a trigger on an idle machine runs one scan; a quiet machine runs no more', () => {
  const { started, s } = drive([0]);
  assert.deepEqual(started, [0]);
  assert.deepEqual([s.running, s.dirty], [false, false]);
});

test('scheduler: triggers during a scan run exactly one more scan, after the gap', () => {
  const { started } = drive([0, 10, 20, 30, 90]);
  assert.deepEqual(started, [0, 1000]);
});

test('scheduler: a trigger inside the gap is not lost and waits for the gap', () => {
  const { started } = drive([0, 500]);
  assert.deepEqual(started, [0, 1000]);
  assert.deepEqual(drive([0, 5000]).started, [0, 5000]);
});

test('scheduler: a burst of triggers never starts a scan while one runs and never runs more than one per gap', () => {
  const burst = Array.from({ length: 200 }, (_, i) => i * 7);
  const { started, s } = drive(burst);
  assert.ok(started.every((t, i) => i === 0 || t - started[i - 1] >= 1000));
  assert.ok(started.length >= 2 && started.length <= 3, String(started));
  assert.equal(s.dirty, false); // the last trigger was served
});

test('scheduler: one wake timer at a time, and an early wake asks again', () => {
  let r = S.schedTrigger(S.newSched(), 0);
  r = S.schedDone(r.s, 100);
  r = S.schedTrigger(r.s, 200);
  assert.equal(r.wake, 800);
  r = S.schedTrigger(r.s, 300);
  assert.equal(r.wake, null);
  const early = S.schedWake(r.s, 900);
  assert.deepEqual([early.run, early.wake], [false, 100]);
  const ok = S.schedWake(early.s, 1000);
  assert.equal(ok.run, true);
});

test('scheduler: refreshDue uses 2 s while a session works and 5 s otherwise', () => {
  assert.deepEqual([S.refreshDue(1999, 0, true), S.refreshDue(2000, 0, true)], [false, true]);
  assert.deepEqual([S.refreshDue(4999, 0, false), S.refreshDue(5000, 0, false)], [false, true]);
});

// ---- The scan on a real folder tree. macOS only: the script uses BSD stat. ----

const mac = { skip: process.platform !== 'darwin' };
const iso = (ms) => new Date(ms).toISOString();
const T0 = Date.UTC(2026, 9, 31, 0, 0, 0);
const line = (type, at, message, extra = {}) => JSON.stringify({ type, timestamp: iso(at), cwd: '/w/proj', gitBranch: 'main', agentId: 'x', message, ...extra });
const asst = (at, id, tokens = 5, stop = 'end_turn') => line('assistant', at, { id, model: 'claude-opus-4', stop_reason: stop, usage: { input_tokens: tokens, output_tokens: 1 }, content: [{ type: 'text', text: 'one two three' }] });

function world() {
  const home = mkdtempSync(tmpdir() + '/board-scan-');
  const w = {
    home, sid: 'sess-1', dir: `${home}/.claude/projects/-w-proj`, pid: 4100, terminal: 't1', calls: [], reads: [], shared: {}, sets: [],
    lstart: 'Sat Oct 31 00:45:56 2026', fail: null,
  };
  mkdirSync(`${w.dir}/${w.sid}/subagents`, { recursive: true });
  w.path = (name, sid = w.sid) => (name === 'main' ? `${w.dir}/${sid}.jsonl` : `${w.dir}/${sid}/subagents/agent-${name}.jsonl`);
  w.addMain = (sid = w.sid) => writeFileSync(w.path('main', sid), [line('user', T0, { content: 'x' }), asst(T0 + 1000, 'm1')].join('\n') + '\n');
  w.addAgent = (id, { finished = false, tokens = 5, sid = w.sid, desc = `Lane 1: job ${id}`, lines = 3, toolUseId } = {}) => {
    mkdirSync(`${w.dir}/${sid}/subagents`, { recursive: true });
    writeFileSync(`${w.dir}/${sid}/subagents/agent-${id}.meta.json`, JSON.stringify({ agentType: 'general-purpose', description: desc, ...(toolUseId ? { toolUseId } : {}), ...(finished ? { finished: true } : {}) }));
    const rows = Array.from({ length: lines }, (_, i) => asst(T0 + 2000 + i * 1000, `${id}-${i}`, tokens, i === lines - 1 ? 'end_turn' : 'tool_use'));
    writeFileSync(w.path(id, sid), rows.join('\n') + '\n');
  };
  w.session = (sid = w.sid, pid = w.pid) => `J\t${JSON.stringify({ pid, sessionId: sid, cwd: '/w/proj', procStart: w.lstart, kind: 'interactive', status: 'idle', name: '', startedAt: T0 })}\nE ${pid} HC_TERMINAL_ID=${w.terminal}\nL ${pid} ${w.lstart}\n`;
  w.live = w.session();
  const run = (script) => new Promise((resolve, reject) => {
    const c = spawn('/bin/sh', ['-c', script]);
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('error', reject);
    c.on('close', (code) => resolve({ code, stdout: out, stderr: '' }));
  });
  w.exec = async (cmd, args) => {
    const script = args[1];
    const kind = script.includes('ps eww') ? 'sessions' : script.includes('stat -f') ? 'stat' : 'read';
    w.calls.push(kind);
    if (w.fail === kind) throw new Error(`boom ${kind}`);
    if (kind === 'sessions') return { code: 0, stdout: w.live, stderr: '' };
    return run(script);
  };
  w.readTextFile = async (p) => { w.reads.push(p); return readFileSync(p, 'utf8'); };
  w.data = (o = {}) => S.createBoardData({ exec: w.exec, readTextFile: w.readTextFile, home, now: () => Date.now(), getShared: (k) => w.shared[k], setShared: (k, v) => { w.sets.push(k); w.shared[k] = v; }, ...o });
  w.agents = [{ address: 't1', app: 'claude-code' }];
  w.done = () => rmSync(home, { recursive: true, force: true });
  return w;
}

// The first scan of a cold cache reads no transcript; scan until nothing is left.
async function settle(d, list, max = 30) {
  let r;
  for (let i = 0; i < max; i++) { r = await d.scan(list); if (!r.stats.partial) break; }
  return r;
}

const rows = (data, terminal = 't1') => data.view().sessions[terminal]?.agents.map((a) => `${a.id}:${a.status}${a.past ? ':past' : ''}`);

test('scan: the first cold scan reads no transcript (rows from the metas, partial); a steady scan makes 2 exec calls and reads nothing', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('aaa'); w.addAgent('bbb', { finished: true });
    const d = w.data();
    const r0 = await d.scan(w.agents);
    assert.deepEqual([r0.stats.partial, r0.stats.bytesRead, r0.stats.fileReads], [true, 0, 2]);
    assert.deepEqual(rows(d).sort(), ['aaa:running', 'bbb:done']);
    const r1 = await settle(d, w.agents);
    assert.equal(r1.changed, true);
    assert.deepEqual(rows(d).sort(), ['aaa:idle', 'bbb:done']);
    assert.equal(d.view().sessions.t1.main.model, 'claude-opus-4');
    assert.equal(r1.stats.partial, false);
    assert.ok(r1.stats.bytesRead > 0);
    w.calls.length = 0; w.reads.length = 0;
    const r2 = await d.scan(w.agents);
    assert.deepEqual(w.calls, ['sessions', 'stat']);
    assert.deepEqual([r2.changed, r2.stats.execCount, r2.stats.bytesRead, r2.stats.fileReads, w.reads.length], [false, 2, 0, 0, 0]);
    assert.deepEqual(rows(d).sort(), ['aaa:idle', 'bbb:done']);
  } finally { w.done(); }
});

test('scan: a finished agent stays in the view hours later, also after a new scan; only clear done removes it (ss-3in.42)', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('fin', { finished: true }); w.addAgent('run');
    let clock = Date.now();
    const d = w.data({ now: () => clock });
    await settle(d, w.agents);
    assert.deepEqual(rows(d).sort(), ['fin:done', 'run:idle']);
    clock += 3 * 3600000; // past the 1 h cache time and the plugin's 5 min cold time
    appendFileSync(w.path('run'), asst(T0 + 90000, 'run-9') + '\n'); // a change, so the scan builds the models again
    await settle(d, w.agents);
    assert.deepEqual(rows(d).sort(), ['fin:done', 'run:idle']);
    d.clear('t1');
    assert.deepEqual(rows(d).sort(), ['run:idle']);
  } finally { w.done(); }
});

test('scan: an agent that appends costs one read of only the new bytes; a finished agent is never read again', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('run'); w.addAgent('fin', { finished: true });
    const d = w.data();
    await settle(d, w.agents);
    const before = d.view().sessions.t1.agents.find((a) => a.id === 'run');
    const extra = asst(T0 + 60000, 'run-9', 100) + '\n';
    appendFileSync(w.path('run'), extra);
    w.calls.length = 0; w.reads.length = 0;
    const r = await d.scan(w.agents);
    assert.deepEqual(w.calls, ['sessions', 'stat', 'read']);
    assert.equal(r.stats.bytesRead, Buffer.byteLength(extra));
    assert.equal(r.changed, true);
    const after = d.view().sessions.t1.agents.find((a) => a.id === 'run');
    assert.equal(after.tokens, before.tokens + 101);
    assert.deepEqual(w.reads, []); // no meta read: the meta did not change
  } finally { w.done(); }
});

test('scan: the byte budget gives partial: true, later scans continue, and the result equals an unbounded scan', mac, async () => {
  const w = world();
  try {
    w.addMain();
    for (const id of ['a1', 'a2', 'a3']) w.addAgent(id, { lines: 40 });
    const total = [w.path('main'), w.path('a1'), w.path('a2'), w.path('a3')].reduce((n, p) => n + statSync(p).size, 0);
    const full = w.data();
    await settle(full, w.agents);
    assert.equal(full.view().partial, false);
    const small = w.data({ budget: Math.floor(total / 3), chunk: 3000 });
    await small.scan(w.agents); // cold: no transcript yet
    const r = await small.scan(w.agents);
    assert.equal(r.stats.partial, true);
    assert.ok(r.stats.bytesRead > 0);
    assert.equal(small.view().partial, true);
    assert.ok(r.stats.bytesRead <= Math.floor(total / 3));
    let n = 1;
    while (small.view().partial && n < 20) { await small.scan(w.agents); n += 1; }
    assert.equal(small.view().partial, false);
    assert.ok(n > 1);
    assert.deepEqual(small.view().sessions.t1.agents, full.view().sessions.t1.agents);
    assert.deepEqual(small.view().sessions.t1.main, full.view().sessions.t1.main);
  } finally { w.done(); }
});

test('scan: a rewritten file is read again from 0', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('r', { lines: 4, tokens: 5 });
    const d = w.data();
    await settle(d, w.agents);
    assert.equal(d.view().sessions.t1.agents[0].tokens, 4 * 6);
    // same size, other first bytes
    w.addAgent('r', { lines: 4, tokens: 5 });
    writeFileSync(w.path('r'), readFileSync(w.path('r'), 'utf8').replace('"cwd":"/w/proj"', '"cwd":"/w/prox"'));
    appendFileSync(w.path('r'), asst(T0 + 9e4, 'r-new', 7) + '\n');
    await d.scan(w.agents);
    assert.equal(d.view().sessions.t1.agents[0].tokens, 4 * 6 + 8);
    // smaller
    w.addAgent('r', { lines: 2, tokens: 5 });
    await d.scan(w.agents);
    assert.equal(d.view().sessions.t1.agents[0].tokens, 2 * 6);
  } finally { w.done(); }
});

test('scan: an exec error keeps the previous rows and sets error; no empty catch hides it; the next scan recovers', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('a');
    const d = w.data();
    await settle(d, w.agents);
    for (const kind of ['sessions', 'stat']) {
      w.fail = kind;
      const r = await d.scan(w.agents);
      assert.equal(r.changed, true);
      assert.match(d.view().error, new RegExp(`boom ${kind}`));
      assert.deepEqual(rows(d), ['a:idle'], `rows kept after a failed ${kind}`);
      w.fail = null;
      await d.scan(w.agents);
      assert.equal(d.view().error, null);
    }
    appendFileSync(w.path('a'), asst(T0 + 70000, 'a-9', 3) + '\n');
    w.fail = 'read';
    await d.scan(w.agents);
    assert.match(d.view().error, /boom read/);
    assert.deepEqual(rows(d), ['a:idle']);
    w.fail = null;
    await d.scan(w.agents);
    assert.equal(d.view().error, null);
  } finally { w.done(); }
});

test('scan: rows stay however old the files are (R1), and an old unfinished agent is not dropped', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('old-done', { finished: true }); w.addAgent('old-run');
    const long = (Date.now() - 3 * 24 * 3600 * 1000) / 1000;
    for (const p of [w.path('main'), w.path('old-done'), w.path('old-run'), w.path('old-done').replace('.jsonl', '.meta.json'), w.path('old-run').replace('.jsonl', '.meta.json')]) utimesSync(p, long, long);
    const d = w.data();
    await settle(d, w.agents);
    assert.deepEqual(rows(d).sort(), ['old-done:done', 'old-run:idle']);
  } finally { w.done(); }
});

test('scan: Clear hides ended rows and persists; setShared runs only when a value changed', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('d1', { finished: true }); w.addAgent('r1');
    const d = w.data();
    await settle(d, w.agents);
    await d.scan(w.agents);
    assert.deepEqual(w.sets, []); // nothing to persist yet
    d.clear('t1');
    assert.deepEqual(rows(d), ['r1:idle']);
    assert.deepEqual(Object.keys(w.shared['agent-board.cleared']), [`${w.sid}/d1`]);
    const n = w.sets.length;
    d.clear('t1'); // nothing new to clear
    assert.equal(w.sets.length, n);
    const second = w.data(); // "restart": a new engine, the same shared state
    await settle(second, w.agents);
    assert.deepEqual(rows(second), ['r1:idle']);
    appendFileSync(w.path('d1'), asst(Date.now() + 5000, 'd1-late', 1) + '\n'); // the cleared agent works again
    writeFileSync(w.path('d1').replace('.jsonl', '.meta.json'), JSON.stringify({ description: 'Lane 1: job d1', agentType: 'general-purpose' }));
    await second.scan(w.agents);
    assert.deepEqual(rows(second).sort(), ['d1:idle', 'r1:idle']);
  } finally { w.done(); }
});

test('scan: /clear in the same process turns the ended agents of the old session into past rows and drops its running ones', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('old-done', { finished: true }); w.addAgent('old-run');
    const d = w.data();
    await settle(d, w.agents);
    // /clear: same pid, new sessionId
    const sid2 = 'sess-2';
    w.addMain(sid2); w.addAgent('new-run', { sid: sid2 });
    w.live = w.session(sid2);
    await d.scan(w.agents);
    assert.deepEqual(w.shared['agent-board.past'].t1.map((e) => e.sessionId), ['sess-1']);
    assert.deepEqual(rows(d).sort(), ['new-run:idle', 'old-done:done:past']);
    // clear hides the past row and removes the past session (R5)
    d.clear('t1');
    assert.deepEqual(rows(d), ['new-run:idle']);
    assert.deepEqual(w.shared['agent-board.past'], {});
    // a restart keeps working: rows come from the files and the persisted maps
    const again = w.data();
    await settle(again, w.agents);
    assert.deepEqual(rows(again), ['new-run:idle']);
  } finally { w.done(); }
});

test('scan: a new process in the terminal (new pid) is not a /clear: no past rows; and when Claude exits the rows and caches go', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('a', { finished: true });
    const d = w.data();
    await settle(d, w.agents);
    w.addMain('sess-3'); w.addAgent('b', { sid: 'sess-3', finished: true });
    w.live = w.session('sess-3', 4200);
    await d.scan(w.agents);
    assert.deepEqual(rows(d), ['b:done']);
    assert.equal(w.shared['agent-board.past'], undefined);
    w.live = '';
    await d.scan(w.agents);
    assert.deepEqual(d.view().sessions, {});
    assert.deepEqual(d.size(), { files: 0, metas: 0, models: 0 });
    assert.deepEqual(d.busy(), false);
  } finally { w.done(); }
});

test('scan: the folders to watch: the sessions folder and each live session (its project folder until it has a subagent folder)', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('a');
    const d = w.data();
    await settle(d, w.agents);
    assert.deepEqual(d.folders(), [`${w.home}/.claude/sessions`, `${w.dir}/${w.sid}`]);
    assert.equal(d.busy(), true);
    rmSync(`${w.dir}/${w.sid}`, { recursive: true });
    await d.scan(w.agents);
    assert.deepEqual(d.folders(), [`${w.home}/.claude/sessions`, w.dir]); // no subagent folder yet: the project folder shows it appear
  } finally { w.done(); }
});

const routeLine = (o) => JSON.stringify({ v: 1, at: 1, sessionId: 'sess-1', subagentType: 'general-purpose', model: 'haiku', star: true, reason: 'jev haiku at 0.93', ...o });

test('scan: routing records join by toolUseId through the real scan; another session file and a missing file do not', mac, async () => {
  const w = world();
  try {
    w.addMain(); w.addAgent('aaa', { toolUseId: 'toolu_a' }); w.addAgent('bbb', { toolUseId: 'toolu_b' });
    const dir = `${w.home}/.claude/agent-board/routes`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/sess-1.jsonl`, [routeLine({ toolUseId: 'toolu_a' }), '{bad', routeLine({ v: 2, toolUseId: 'toolu_b' }), routeLine({ toolUseId: 'toolu_b', star: false, reason: null, model: null })].join('\n') + '\n');
    writeFileSync(`${dir}/other.jsonl`, routeLine({ toolUseId: 'toolu_b', reason: 'wrong' }) + '\n');
    const d = w.data();
    await settle(d, w.agents);
    const by = Object.fromEntries(d.view().sessions.t1.agents.map((a) => [a.id, [a.isStar, a.route]]));
    assert.deepEqual(by, { aaa: [true, 'jev haiku at 0.93'], bbb: [false, null] });
    rmSync(dir, { recursive: true });
    const d2 = w.data();
    await settle(d2, w.agents);
    assert.deepEqual(d2.view().sessions.t1.agents.map((a) => a.isStar), [false, false]);
  } finally { w.done(); }
});

test('scan: a failed call the board reads late flashes from the scan that first sees it; an old one at start does not', mac, async () => {
  const w = world();
  try {
    w.addMain();
    const fail = (at, id) => [
      line('assistant', at - 200, { id: `m-${id}`, model: 'claude-opus-4', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'x' } }] }),
      line('user', at, { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'boom', is_error: true }] }),
    ].join('\n') + '\n';
    appendFileSync(w.path('main'), fail(T0 + 5000, 'c-old'));
    let clock = T0 + 60000;
    const d = w.data({ now: () => clock });
    await settle(d, w.agents);
    assert.equal(d.view().sessions.t1.main.flashAt, T0 + 5000); // 55 s old at the first look: keeps its time, no flash
    appendFileSync(w.path('main'), fail(clock - 1500, 'c-new')); // written 1.5 s before this scan
    await settle(d, w.agents);
    assert.equal(d.view().sessions.t1.main.flashAt, clock);
    clock += 2000;
    await d.scan(w.agents);
    assert.equal(d.view().sessions.t1.main.flashAt, T0 + 60000); // the start stays: the flash is over
  } finally { w.done(); }
});

test('scan: a session without subagents has one cold scan, then its main transcript is read (no endless cold scans)', mac, async () => {
  const w = world();
  try {
    w.addMain();
    const d = w.data();
    const r0 = await d.scan(w.agents);
    assert.deepEqual([r0.stats.partial, r0.stats.bytesRead, d.view().sessions.t1.main.model], [true, 0, null]);
    const r1 = await d.scan(w.agents);
    assert.deepEqual([r1.stats.partial, r1.stats.bytesRead > 0, d.view().sessions.t1.main.model], [false, true, 'claude-opus-4']);
  } finally { w.done(); }
});
