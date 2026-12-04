// Board data 3: bounded reads, the scan loop and the refresh scheduler. No Herdr imports: the host calls
// (exec, readTextFile, shared state, clock) come in through createBoardData, so plain node runs it with stubs.
import { joinRoutes, foldTranscript, buildSessionModel, stampFlashes, linkSessions, sessionsScript, parseSessionScan, rollPast, linkMemo, applyRetention, clearEnded } from './logic.js';

export const SCAN_BUDGET = 3 * 1024 * 1024; // transcript bytes read per scan
export const CHUNK_MAX = 900 * 1024; // bytes per exec read (exec stops at 8 MiB of output)
export const PASS_BYTES = 512 * 1024; // bytes per read pass: the time check runs between passes
export const SCAN_TIME_MS = 1500; // no new read pass this long after the scan started; the next scan continues
export const READ_PARALLEL = 6;
export const MIN_GAP_MS = 1000; // between two scan starts
export const BUSY_MS = 2000; // safety-net period while a session has a running or idle agent
export const IDLE_MS = 5000; // safety-net period otherwise
export const KEY_CLEARED = 'agent-board.cleared';
export const KEY_PAST = 'agent-board.past';

const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const short = (e) => String(e?.message || e).replace(/\s+/g, ' ').slice(0, 120);

// ---- Pure: reads ----

// Bytes of the UTF-8 form of s. The regex strips ASCII fast; only the rest is counted by code point.
export function utf8Len(s) {
  const rest = s.replace(/[\x00-\x7f]/g, '');
  let n = s.length - rest.length;
  for (const ch of rest) { const c = ch.codePointAt(0); n += c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; }
  return n;
}

// Does the file hold bytes we have not seen? c = the cache entry, f = { size }.
const wants = (f, c) => (c ? f.size !== c.seen : f.size > 0);

// files: [{ path, size, mtimeMs, rank }]. cache: { [path]: { offset, seen } }: offset = the start of the first line not
// folded yet, seen = how far the last read looked (the size when it reached the end of the file).
// Returns the next pass: reads [{ path, from, len }] (one chunk of at most `chunk` bytes per file, lowest rank first,
// newest file first, the sum at most `budget`), resets [path] (the file shrank: a rewrite, read it again from 0), and
// partial: true when bytes are still unread after this pass.
export function planReads({ files, cache, budget, chunk = CHUNK_MAX }) {
  const resets = [];
  const todo = [];
  for (const f of files) {
    let c = cache[f.path];
    if (c && f.size < c.seen) { resets.push(f.path); c = null; }
    if (wants(f, c)) todo.push({ f, from: c ? c.offset : 0 });
  }
  todo.sort((a, b) => a.f.rank - b.f.rank || b.f.mtimeMs - a.f.mtimeMs || (a.f.path < b.f.path ? -1 : 1));
  const reads = [];
  let left = budget;
  let partial = false;
  for (const { f, from } of todo) {
    const len = Math.min(chunk, f.size - from, left);
    if (len <= 0) { partial = partial || f.size > from; continue; }
    reads.push({ path: f.path, from, len });
    left -= len;
    if (from + len < f.size) partial = true;
  }
  return { reads, resets, partial };
}

// The shell script of one read. The first output line is cksum of the first 64 bytes (a changed head = a rewrite),
// the rest is the chunk. tail -c +N counts from 1.
export const readScript = (path, from, len) => `f=${shq(path)}; head -c 64 "$f" | cksum; tail -c +${from + 1} "$f" | head -c ${len}`;

export function parseRead(text) {
  const i = String(text ?? '').indexOf('\n');
  return i < 0 ? { head: '', body: '' } : { head: text.slice(0, i).trim(), body: text.slice(i + 1) };
}

// Turns one read into the new cache entry and the text to fold. cur = the entry before (or undefined), req = the read
// ({ from, len }), res = parseRead output, file = { size, mtimeMs } from the listing. Cuts the text after the last
// newline, so the offset never splits a multi-byte character; the rest is read again next time. A first-bytes
// mismatch returns { reset: true }: drop the entry and read the file again from 0.
export function applyRead(cur, req, res, file) {
  if (cur && cur.head !== res.head) return { reset: true };
  const nl = res.body.lastIndexOf('\n');
  let feed = '';
  let used = 0;
  if (nl >= 0) { feed = res.body.slice(0, nl + 1); used = utf8Len(feed); }
  else if (req.from + req.len < file.size) { feed = res.body; used = req.len; } // one line longer than the chunk
  // shortcut: a line longer than CHUNK_MAX is folded in pieces; a piece may cut a multi-byte character. Such lines are blobs the fold skips.
  return { entry: { head: res.head, offset: req.from + used, seen: req.from + req.len, size: file.size, mtimeMs: file.mtimeMs }, feed, used };
}

// One stat call per target; the glob is outside the quotes. A missing file prints nothing on stdout.
export function statScript(targets) {
  return `${targets.map((t) => `stat -f '%z %m %N' ${shq(t.main)} ${shq(t.subdir)}/agent-*.meta.json ${shq(t.subdir)}/agent-*.jsonl 2>/dev/null`).join('\n')}\ntrue`;
}

// "<size> <mtime in s> <path>" per line -> Map path -> { size, mtimeMs }.
export function parseStat(text) {
  const out = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = /^(\d+) (\d+) (.+)$/.exec(line);
    if (m) out.set(m[3], { size: Number(m[1]), mtimeMs: Number(m[2]) * 1000 });
  }
  return out;
}

// ---- Pure: the refresh scheduler. Every call returns { s, run, wake }: the new state, start a scan now, call
// schedWake after `wake` ms. A trigger while a scan runs or inside the gap only marks the state dirty: no trigger is lost,
// and any number of them cause exactly one more scan.

export const newSched = () => ({ running: false, dirty: false, waking: false, last: -Infinity });

export function schedTrigger(s, now, gap = MIN_GAP_MS) {
  if (s.running) return { s: { ...s, dirty: true }, run: false, wake: null };
  const wait = s.last + gap - now;
  if (wait > 0) return { s: { ...s, dirty: true, waking: true }, run: false, wake: s.waking ? null : wait };
  return { s: { ...s, running: true, dirty: false, waking: false, last: now }, run: true, wake: null };
}

export function schedDone(s, now, gap = MIN_GAP_MS) {
  const idle = { ...s, running: false };
  return s.dirty ? schedTrigger(idle, now, gap) : { s: idle, run: false, wake: null };
}

export function schedWake(s, now, gap = MIN_GAP_MS) {
  const woke = { ...s, waking: false };
  return s.dirty ? schedTrigger(woke, now, gap) : { s: woke, run: false, wake: null };
}

// Safety net: is a scan due without any event? busy = a session has a running or idle agent.
export const refreshDue = (now, lastEnd, busy) => now - lastEnd >= (busy ? BUSY_MS : IDLE_MS);

// ---- IO ----

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

const AGENT = /\/subagents\/agent-([^/]+)\.(meta\.json|jsonl)$/;

// deps: exec(cmd, args) -> { code, stdout }, readTextFile(path), home, now(), getShared(key), setShared(key, value),
// budget (override SCAN_BUDGET for tests).
export function createBoardData({ exec, readTextFile, home, now = Date.now, getShared, setShared, budget = SCAN_BUDGET, chunk = CHUNK_MAX }) {
  const root = `${home}/.claude/projects`;
  const files = new Map(); // transcript path -> { head, offset, seen, size, mtimeMs, state }
  const metas = new Map(); // meta path -> { size, mtimeMs, text, finished }
  const last = new Map(); // target id -> last good session model, kept when a read fails
  const flashes = new Map(); // target id + row id -> when the board first saw the row's flash event (stampFlashes)
  let wasCold = false; // the last scan was a cold one
  let prevLinks = {};
  let raw = { models: {}, pastModels: {}, terminals: [] };
  let sig = null;
  let current = { error: null, partial: false, scannedAt: 0, stats: null, busy: false, folders: [] };

  const persist = (key, before, after) => {
    if (JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)) setShared(key, after);
  };
  const retention = (cleared, past) => ({ models: raw.models, pastModels: raw.pastModels, terminals: raw.terminals, cleared, past });

  // What a board shows now: retention applied to the last scan with the persisted cleared and past maps.
  function view() {
    const r = applyRetention(retention(getShared(KEY_CLEARED) || {}, getShared(KEY_PAST) || {}));
    return { sessions: r.sessions, partial: current.partial, error: current.error, scannedAt: current.scannedAt, stats: current.stats };
  }

  // R2. Persists the cleared map; the ended rows of the terminal vanish from view().
  function clear(terminal) {
    const cleared = getShared(KEY_CLEARED) || {};
    const past = getShared(KEY_PAST) || {};
    const next = clearEnded(retention(cleared, past), terminal, now());
    persist(KEY_CLEARED, cleared, next.cleared);
    persist(KEY_PAST, past, next.past);
  }

  async function scan(list) {
    const t0 = now();
    const st = { execCount: 0, fileReads: 0, bytesRead: 0, passes: 0, partial: false, sessions: 0, files: 0, scanMs: 0, discoverMs: 0, statMs: 0, metaMs: 0, readMs: 0, buildMs: 0 };
    const sh = (script) => { st.execCount += 1; return exec('/bin/sh', ['-c', script]); };
    const finish = (changed, error, busy = current.busy) => {
      st.scanMs = now() - t0;
      const moved = changed || error !== current.error || st.partial !== current.partial;
      current = { ...current, error, partial: st.partial, scannedAt: now(), stats: st, busy };
      return { changed: moved, stats: st };
    };

    // 1. Which Claude sessions are live, and in which terminal.
    let links;
    let sessionsText;
    try {
      const r = await sh(sessionsScript(home));
      if (r?.code !== 0) throw new Error(`sessions script exit ${r?.code}`);
      sessionsText = r.stdout;
      const { sessions, envByPid } = parseSessionScan(sessionsText);
      links = linkSessions({ sessions, envByPid, agents: list }).links;
    } catch (e) { return finish(false, `sessions: ${short(e)}`); }
    st.sessions = links.length;
    st.discoverMs = now() - t0;

    // 2. R3: a changed sessionId with the same pid is a /clear.
    const past0 = getShared(KEY_PAST) || {};
    const past1 = rollPast({ prev: prevLinks, links, past: past0, now: now() });
    prevLinks = linkMemo(links);
    persist(KEY_PAST, past0, past1);

    const targets = [];
    const add = (id, terminal, e, past, link) => {
      const dir = `${root}/${e.projectDir}`;
      targets.push({ id, terminal, past, link, sessionId: e.sessionId, main: `${dir}/${e.sessionId}.jsonl`, subdir: `${dir}/${e.sessionId}/subagents`, metas: [], jsonls: new Map(), mainFile: null, error: null });
    };
    for (const l of links) add(l.terminal, l.terminal, l, false, l);
    for (const l of links) for (const e of past1[l.terminal] || []) if (e.sessionId !== l.sessionId) add(e.sessionId, l.terminal, e, true, { key: l.terminal, terminal: l.terminal, sessionId: e.sessionId, cwd: e.cwd });
    const claude = list.filter((a) => a.app === 'claude-code').map((a) => a.address).join(' ');

    // 3. One stat call lists every file of every target.
    let statText = '';
    const t2 = now();
    if (targets.length) {
      try {
        const r = await sh(statScript(targets));
        statText = r?.stdout || '';
      } catch (e) {
        for (const t of targets) t.error = `stat: ${short(e)}`;
        return keepPrevious(targets, finish);
      }
    }
    // Watch the sessions folder and, per live session, its folder; until the session has a subagent folder, its project folder.
    current.folders = [`${home}/.claude/sessions`, ...targets.filter((t) => !t.past).map((t) => (statText.includes(`${t.subdir}/`) ? t.subdir.replace(/\/subagents$/, '') : t.main.slice(0, t.main.lastIndexOf('/'))))];
    st.statMs = now() - t2;
    const nextSig = [sessionsText, statText, claude, JSON.stringify(getShared(KEY_CLEARED) ?? null), JSON.stringify(past1)].join('\u0001');
    if (nextSig === sig && !current.partial && !current.error) return finish(false, null); // steady state: nothing to read or build
    const listing = parseStat(statText);
    // The first scan of a cold cache reads no transcript: the host is busy drawing the new board then, and the rows
    // (names, finished or not) come from the meta files. The next scans read the transcripts, in bounded passes.
    // Only one cold scan in a row: a session without subagents has no meta, so the cache stays empty until a read.
    const cold = files.size === 0 && metas.size === 0 && !wasCold;
    wasCold = cold;

    // 4. Classify the files of each target.
    const live = new Set(listing.keys());
    for (const t of targets) {
      for (const [path, f] of listing) {
        if (path === t.main) { t.mainFile = { path, ...f }; continue; }
        const m = path.startsWith(t.subdir) ? AGENT.exec(path) : null;
        if (!m) continue;
        if (m[2] === 'jsonl') t.jsonls.set(m[1], { path, ...f });
        else t.metas.push({ id: m[1], path, ...f });
      }
    }

    // 5. Meta files: small, read whole, only when size or mtime changed.
    const t3 = now();
    const stale = targets.flatMap((t) => t.metas.map((m) => ({ t, m }))).filter(({ m }) => {
      const c = metas.get(m.path);
      return !c || c.size !== m.size || c.mtimeMs !== m.mtimeMs;
    });
    await pool(stale, READ_PARALLEL, async ({ t, m }) => {
      try {
        st.fileReads += 1;
        const text = await readTextFile(m.path);
        if (text == null) return;
        let finished = false;
        try { finished = JSON.parse(text)?.finished === true; } catch (e) { /* a bad meta: the model skips that agent */ }
        metas.set(m.path, { size: m.size, mtimeMs: m.mtimeMs, text, finished });
      } catch (e) { t.error = `meta read: ${short(e)}`; }
    });

    st.metaMs = now() - t3;
    // 6. Transcripts: passes of bounded reads. Unfinished agents first, then the main transcript of a live session,
    // then finished agents (read once), then past sessions.
    const byPath = new Map();
    const rankOf = (t, kind, id) => (t.past ? 3 : kind === 'main' ? 1 : metas.get(`${t.subdir}/agent-${id}.meta.json`)?.finished ? 2 : 0);
    for (const t of targets) {
      if (t.mainFile) byPath.set(t.mainFile.path, { ...t.mainFile, rank: rankOf(t, 'main'), t });
      for (const [id, f] of t.jsonls) byPath.set(f.path, { ...f, rank: rankOf(t, 'agent', id), t });
    }
    const all = [...byPath.values()];
    st.files = all.length;
    const cache = () => Object.fromEntries(files);
    let left = budget;
    const t1 = now();
    while (!cold && left > 0 && now() - t0 < SCAN_TIME_MS) {
      const plan = planReads({ files: all, cache: cache(), budget: Math.min(left, PASS_BYTES), chunk });
      for (const p of plan.resets) files.delete(p);
      if (!plan.reads.length) break;
      st.passes += 1;
      await pool(plan.reads, READ_PARALLEL, async (req) => {
        const f = byPath.get(req.path);
        try {
          const r = await sh(readScript(req.path, req.from, req.len));
          if (r?.code !== 0) throw new Error(`read exit ${r?.code}`);
          const cur = files.get(req.path);
          const out = applyRead(req.from === 0 ? undefined : cur, req, parseRead(r.stdout), f);
          st.bytesRead += req.len;
          left -= req.len;
          if (out.reset) { files.delete(req.path); return; }
          files.set(req.path, { ...out.entry, state: out.feed ? foldTranscript(req.from === 0 ? undefined : cur?.state, out.feed) : cur?.state });
        } catch (e) { f.t.error = `read: ${short(e)}`; }
      });
    }
    st.readMs = now() - t1;
    const t4 = now();
    const rest = planReads({ files: all, cache: cache(), budget: 0, chunk });
    st.partial = rest.partial;
    const partialPaths = new Set(all.filter((f) => wants(f, files.get(f.path)) || rest.resets.includes(f.path)).map((f) => f.path));

    // 7. Build one model per target. A target with an error keeps its last rows.
    const models = {};
    const pastModels = {};
    let error = null;
    let busy = false;
    for (const t of targets) {
      const agents = t.metas.flatMap((m) => {
        const c = metas.get(m.path);
        const j = t.jsonls.get(m.id);
        return c ? [{ id: m.id, metaText: c.text, state: j ? files.get(j.path)?.state : undefined, mtimeMs: m.mtimeMs }] : [];
      });
      const model = stampFlashes(flashes, t.id, buildSessionModel({ session: t.link, main: t.mainFile ? files.get(t.mainFile.path)?.state ?? null : null, agents, ownerAlive: true }), now());
      // Routing records of this session (route-hook). A missing file is normal: the rows keep the meta model, no star.
      if (model.agents.some((a) => a.toolUseId)) {
        try { model.agents = joinRoutes(model.agents, await readTextFile(`${home}/.claude/agent-board/routes/${t.sessionId}.jsonl`)); } catch (e) { /* no file: hook not installed or old session */ }
      }
      model.partial = [t.mainFile, ...t.jsonls.values()].some((f) => f && partialPaths.has(f.path));
      model.error = t.error;
      const prior = last.get(t.id);
      const out = t.error && prior ? { ...prior, error: t.error } : model;
      last.set(t.id, out);
      error = error || t.error;
      (t.past ? pastModels : models)[t.past ? t.sessionId : t.terminal] = out;
      if (!t.past && out.agents.some((a) => a.status === 'running' || a.status === 'idle')) busy = true;
    }

    st.buildMs = now() - t4;
    // 8. Forget what no longer exists: files, metas, models of closed terminals and cleared past sessions.
    for (const k of [...files.keys()]) if (!live.has(k) && !targets.some((t) => t.error)) files.delete(k);
    for (const k of [...metas.keys()]) if (!live.has(k) && !targets.some((t) => t.error)) metas.delete(k);
    const ids = new Set(targets.map((t) => t.id));
    for (const k of [...last.keys()]) if (!ids.has(k)) last.delete(k);
    for (const k of [...flashes.keys()]) if (!ids.has(k.split('\n')[0])) flashes.delete(k);

    // 9. Retention, then persist what changed (only then: setShared re-renders every mod).
    // R4 prunes the past of terminals without a live session, but not while Herdr has not listed its agents yet.
    const terminals = links.map((l) => l.terminal);
    raw = { models, pastModels, terminals: list.length ? terminals : [...new Set([...terminals, ...Object.keys(past1)])] };
    const cleared = getShared(KEY_CLEARED) || {};
    const r = applyRetention(retention(cleared, past1));
    persist(KEY_CLEARED, cleared, r.cleared);
    persist(KEY_PAST, past1, r.past);
    sig = nextSig;
    return finish(true, error, busy);
  }

  // A stat failure: keep the previous models of those targets, show the error.
  function keepPrevious(targets, finish) {
    const models = {};
    const pastModels = {};
    for (const t of targets) {
      const prior = last.get(t.id);
      if (prior) (t.past ? pastModels : models)[t.past ? t.sessionId : t.terminal] = { ...prior, error: t.error };
    }
    raw = { ...raw, models, pastModels };
    sig = null;
    return finish(true, targets[0]?.error || null);
  }

  // An unexpected exception in scan: keep the rows, show the error.
  function fail(e) {
    current = { ...current, error: `scan: ${short(e)}`, scannedAt: now() };
    sig = null;
  }

  return { scan, fail, view, clear, folders: () => current.folders, busy: () => current.busy, size: () => ({ files: files.size, metas: metas.size, models: last.size }) };
}
