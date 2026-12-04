// Pure board logic. No Herdr imports, so plain node runs it.
const COLD_MS = 3600000; // Claude Code subscriber prompt-cache TTL: 1 h (5 min only in overage; not detected)
const SOON_MS = 300000;
const QUIET_MS = 180000;

const STATUS = {
  blocked: { word: 'blocked', glyph: '!', color: 'blocked', rank: 0 },
  working: { word: 'working', glyph: '●', color: 'working', rank: 1 },
  done: { word: 'done', glyph: '✓', color: 'done', rank: 2 },
  idle: { word: 'idle', glyph: '○', color: 'idle', rank: 3 },
};

// Unknown status falls back to idle.
const statusInfo = (s) => STATUS[s] || STATUS.idle;

// blocked, working, done, idle; ties by seq descending. Returns a new array.
const sortAgents = (agents) =>
  [...agents].sort(
    (a, b) => statusInfo(a.status).rank - statusInfo(b.status).rank || (b.seq || 0) - (a.seq || 0),
  );

// Groups keep the order in which each space first appears in the sorted list.
function groupBySpace(agents) {
  const groups = [];
  const byName = new Map();
  for (const a of sortAgents(agents)) {
    const name = a.space_name || '';
    if (!byName.has(name)) {
      const g = { space: name, agents: [] };
      byName.set(name, g);
      groups.push(g);
    }
    byName.get(name).agents.push(a);
  }
  return groups;
}

// m:ss, for example 65000 -> "1:05". Negative or bad input gives "0:00".
function formatClock(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Cache countdown: claude-code only, idle only. since = ms when the seq last changed.
// state: 'none' | 'left' | 'soon' (under 5 min) | 'cold'.
function cacheState(agent, since, now, ttl = COLD_MS) {
  if (agent.app !== 'claude-code' || agent.status !== 'idle' || since == null) {
    return { state: 'none', label: '' };
  }
  const left = ttl - (now - since);
  if (left <= 0) return { state: 'cold', label: 'cold' };
  const state = left < SOON_MS ? 'soon' : 'left';
  // Round up to the next whole second so the label never shows 0:00 before cold.
  const secs = Math.ceil(left / 1000) * 1000;
  return { state, label: `cache ${formatClock(secs)} left` };
}

// Working with no seq change for 3 minutes.
const isQuiet = (agent, since, now) =>
  agent.status === 'working' && since != null && now - since >= QUIET_MS;

// True once per quiet episode. notified maps address -> the `since` of the episode already announced.
function takeQuiet(notified, agent, since, now) {
  if (!isQuiet(agent, since, now) || notified[agent.address] === since) return false;
  notified[agent.address] = since;
  return true;
}

// Claude Code writes ~/.claude/projects/<cwd with every non-alphanumeric as "-">/<session>.jsonl.
const projectDir = (cwd) => (cwd || '').replace(/[^A-Za-z0-9]/g, '-');

const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

// Shell script for the session scan. Prints J lines (one session file as one line of JSON), then for all
// their pids E lines ("E pid HC_TERMINAL_ID=..", "E pid HC_SCOPE=..") and L lines ("L pid <start in UTC>").
// The shell filters the process environment: no other variable reaches JS. Only <pid>.json files are read.
const sessionsScript = (home) => `d=${shq(`${home}/.claude/sessions`)}
pids=
for f in "$d"/[0-9]*.json; do
[ -f "$f" ] || continue
p=$(basename "$f" .json)
case "$p" in *[!0-9]*) continue;; esac
printf 'J\\t'; tr -d '\\n' < "$f"; echo
pids="$pids,$p"
done
if [ -n "$pids" ]; then
pids=\${pids#,}
ps eww -o pid=,command= -p "$pids" | awk '{p=$1; for(i=2;i<=NF;i++) if ($i ~ /^(HC_TERMINAL_ID|HC_SCOPE)=/) print "E", p, $i}'
TZ=UTC ps -o pid=,lstart= -p "$pids" | sed 's/^ */L /'
fi`;

// Parses the sessionsScript output. A bad line is skipped, never thrown.
// Returns { sessions: [{ pid, sessionId, cwd, procStart, kind, status, name, startedAt }],
//           envByPid: { [pid]: { terminal, scope, lstart } } }.
function parseSessionScan(text) {
  const sessions = [];
  const envByPid = {};
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('J\t')) {
      let j;
      try { j = JSON.parse(line.slice(2)); } catch { continue; }
      const pid = Number(j?.pid);
      if (!Number.isInteger(pid) || pid <= 0 || !/^[\w-]+$/.test(String(j.sessionId || ''))) continue;
      sessions.push({ pid, sessionId: j.sessionId, cwd: j.cwd || '', procStart: j.procStart || '', kind: j.kind || '',
        status: j.status || '', name: j.name || '', startedAt: Number(j.startedAt) || 0 });
      continue;
    }
    const m = /^([EL]) (\d+) (.*)$/.exec(line);
    if (!m) continue;
    const e = envByPid[m[2]] || (envByPid[m[2]] = {});
    if (m[1] === 'L') { e.lstart = m[3].trim(); continue; }
    const [k, ...v] = m[3].split('=');
    if (k === 'HC_TERMINAL_ID') e.terminal = v.join('=');
    else if (k === 'HC_SCOPE') e.scope = v.join('=');
  }
  return { sessions, envByPid };
}

// ps prints a day below 10 with two spaces; compare with the spaces collapsed.
const normStart = (s) => String(s || '').trim().replace(/\s+/g, ' ');

// Live = the pid has a ps line, its start equals procStart (pid reuse guard), and the session is interactive.
const isLiveSession = (session, env) =>
  Boolean(env && env.lstart && session?.kind === 'interactive' && normStart(env.lstart) === normStart(session.procStart));

// Joins live sessions to claude-code terminals by HC_TERMINAL_ID only. No cwd guess.
// links: one per terminal, the newest session wins. unlinked: { sessionId, pid, terminal, reason } with reason
// "no link" (no terminal id, or no local claude-code terminal with that address), "duplicate", or "remote"
// (a claude-code terminal on another machine: its address holds "/").
function linkSessions({ sessions = [], envByPid = {}, agents = [] } = {}) {
  const claude = agents.filter((a) => a.app === 'claude-code');
  const local = new Set(claude.map((a) => a.address).filter((t) => !String(t).includes('/')));
  const unlinked = claude.filter((a) => String(a.address).includes('/'))
    .map((a) => ({ sessionId: null, pid: null, terminal: a.address, reason: 'remote' }));
  const byTerminal = new Map();
  for (const s of sessions) {
    const env = envByPid[s.pid];
    if (!isLiveSession(s, env)) continue;
    const terminal = env.terminal || '';
    const rest = { sessionId: s.sessionId, pid: s.pid, terminal };
    if (!local.has(terminal)) { unlinked.push({ ...rest, reason: 'no link' }); continue; }
    const prev = byTerminal.get(terminal);
    if (!prev) { byTerminal.set(terminal, s); continue; }
    const [win, lose] = s.startedAt > prev.startedAt ? [s, prev] : [prev, s];
    byTerminal.set(terminal, win);
    unlinked.push({ sessionId: lose.sessionId, pid: lose.pid, terminal, reason: 'duplicate' });
  }
  const links = [...byTerminal].map(([terminal, s]) => ({ key: terminal, terminal, pid: s.pid, sessionId: s.sessionId,
    cwd: s.cwd, projectDir: projectDir(s.cwd), name: s.name, status: s.status, link: 'env' }));
  return { links, unlinked };
}

// ---- Board data 2: the agent model from the Claude Code files. Pure: no IO, no clock, no age cutoff. ----

const BLOB = '{"type":"api-request-blob"'; // big lines: skip them before JSON.parse
const KEEP_IDS = 50; // usage entries kept in a transcript state; the totals already hold the older ones
const KEEP_CALLS = 5;
const LABEL_MAX = 200;
// The input fields that name what a tool call works on: the first non-empty one wins (the plugin's BRIEF_KEYS).
const BRIEF_KEYS = ['description', 'file_path', 'command', 'pattern', 'url', 'query', 'skill', 'to'];

const num = (v) => Number(v) || 0;
const ms = (t) => { const n = Date.parse(t); return Number.isFinite(n) ? n : null; };
const words = (t) => (t.trim() ? t.trim().split(/\s+/).length : 0);

// "Tool: value": first line only, a path keeps its last segment. No value: just the tool name.
function toolLabel(name, input) {
  const v = BRIEF_KEYS.map((k) => input?.[k]).find((x) => typeof x === 'string' && x !== '');
  if (v === undefined) return String(name);
  const line = v.split('\n')[0];
  return `${name}: ${line.startsWith('/') ? line.split('/').pop() : line}`.slice(0, LABEL_MAX);
}

const newTranscript = () => ({
  carry: '', skip: false, first: null, lastAt: null, lastApiAt: null, model: null,
  usageById: {}, order: [], tokens: 0, cached: 0, tier: null,
  calls: {}, toolCount: 0, failCount: 0, flashAt: null, last: [], sentToMain: false, lastText: null, stopReason: null, lastKind: null, ended: [],
  turnAt: null, turnSeen: false, turnMs: 0,
});

// One API response is written as several lines with one message.id (one per content block). Early lines hold a
// stub output_tokens, the last line holds the final one: per id keep the largest of each number.
function addUsage(s, id, u, at) {
  const cc = u.cache_creation || {};
  const cur = { t: num(u.input_tokens) + num(u.output_tokens) + num(u.cache_creation_input_tokens), c: num(u.cache_read_input_tokens),
    m5: num(cc.ephemeral_5m_input_tokens), h1: num(cc.ephemeral_1h_input_tokens) };
  const prev = s.usageById[id];
  if (prev) for (const k of Object.keys(cur)) cur[k] = Math.max(cur[k], prev[k]);
  else s.order.push(id);
  s.tokens += cur.t - (prev ? prev.t : 0);
  s.cached += cur.c - (prev ? prev.c : 0);
  s.usageById[id] = cur;
  if (cur.h1 > 0) s.tier = '1h';
  else if (cur.m5 > 0) s.tier = '5m';
  if (at != null) s.lastApiAt = at;
  while (s.order.length > KEEP_IDS) delete s.usageById[s.order.shift()];
}

// Claude Code tells the main loop how a background agent ended: <task-notification><task-id>AGENT</task-id>...<status>S</status>.
// task-id is the agent id; S is completed, failed, killed or stopped. Only the last three are kept (completed is meta.finished).
const NOTE = /^<task-notification>\s*<task-id>([^<]+)<\/task-id>[\s\S]*?<status>([^<]+)<\/status>/;
function noteEnded(s, text) {
  const m = NOTE.exec(text);
  if (!m || !['failed', 'killed', 'stopped'].includes(m[2])) return;
  s.ended = s.ended.filter((e) => e[0] !== m[1]).concat([[m[1], m[2]]]).slice(-KEEP_IDS);
}

// Turn rule (bead ss-3in.38, read from real transcripts). A turn runs from the last user record before the first
// assistant record, to the assistant record whose stop_reason is not tool_use (the model finished) or to an
// interrupt record. A tool_result user record and a user record after the first assistant record are inside the turn.
// turnAt is the start of the open turn (null when none). turnSeen: an assistant record came in the open turn.
// turnMs adds up the finished turns. shortcut: a process killed in a turn leaves it open, the next prompt then joins it.
const INTERRUPT = '[Request interrupted';
function endTurn(s, at) {
  if (s.turnAt != null && s.turnSeen && at != null) s.turnMs += Math.max(0, at - s.turnAt);
  s.turnAt = null;
  s.turnSeen = false;
}

function foldLine(s, line) {
  let r;
  try { r = JSON.parse(line); } catch { return; }
  if (!r || typeof r !== 'object') return;
  const at = ms(r.timestamp);
  // An agent file starts with the record that has all of these. A main file starts with records that have none.
  if (!s.first && at != null) s.first = { at, cwd: '', gitBranch: null, agentId: null };
  if (s.first && !s.first.cwd && r.cwd) Object.assign(s.first, { cwd: r.cwd, gitBranch: r.gitBranch || null, agentId: r.agentId || null });
  if (at != null) s.lastAt = at;
  const m = r.message;
  if (r.type === 'queue-operation' && typeof r.content === 'string') noteEnded(s, r.content);
  const blocks = Array.isArray(m?.content) ? m.content : [];
  if (r.type === 'assistant' && m) {
    s.lastKind = 'assistant';
    s.stopReason = m.stop_reason ?? null;
    if (m.model && m.model !== '<synthetic>') s.model = m.model;
    if (s.turnAt != null) {
      s.turnSeen = true;
      if (m.stop_reason && m.stop_reason !== 'tool_use') endTurn(s, at);
    }
    if (m.usage && m.id) addUsage(s, m.id, m.usage, at);
    let text = null;
    let tool = false;
    for (const b of blocks) {
      if (b?.type === 'text' && typeof b.text === 'string') text = b.text;
      if (b?.type !== 'tool_use' || !b.id) continue;
      tool = true;
      if (s.calls[b.id] || s.last.some((c) => c.id === b.id)) continue; // the same block written twice
      const label = toolLabel(b.name, b.input);
      s.calls[b.id] = { label, at };
      s.toolCount += 1;
      s.last.push({ id: b.id, label, at, end: null, isError: false });
      if (s.last.length > KEEP_CALLS) s.last.shift();
      if (b.name === 'SendMessage' && b.input?.to === 'main') s.sentToMain = true;
    }
    if (text !== null && !tool) s.lastText = words(text);
  } else if (r.type === 'user' && m) {
    s.lastKind = 'user';
    if (typeof m.content === 'string') noteEnded(s, m.content);
    if (!blocks.some((b) => b?.type === 'tool_result')) {
      const t = typeof m.content === 'string' ? m.content : blocks.find((b) => b?.type === 'text')?.text;
      if (typeof t === 'string' && t.startsWith(INTERRUPT)) endTurn(s, at);
      else if (at != null && !s.turnSeen) s.turnAt = at;
    }
    for (const b of blocks) {
      if (b?.type !== 'tool_result' || !b.tool_use_id) continue;
      delete s.calls[b.tool_use_id];
      const isError = b.is_error === true;
      if (isError) s.failCount += 1;
      if (isError && at != null) s.flashAt = at; // the plugin flashes a failed call (register.tsx:393)
      const c = s.last.find((x) => x.id === b.tool_use_id);
      if (c) { c.end = at; c.isError = isError; }
    }
  }
}

// Incremental: feed the file text in any chunks, the result equals one call with the whole text. Only complete
// lines are parsed. The partial last line waits in state.carry; a blob line is never kept (skip). The state is
// plain JSON and the function returns a new one.
function foldTranscript(state, text) {
  const s = JSON.parse(JSON.stringify({ ...newTranscript(), ...state }));
  const parts = String(text ?? '').split('\n');
  const last = parts.length - 1;
  parts.forEach((part, i) => {
    const whole = i === 0 && !s.skip ? s.carry + part : part;
    if (i === last) { // no newline after it yet
      s.carry = s.skip || whole.startsWith(BLOB) ? '' : whole;
      s.skip = s.skip || whole.startsWith(BLOB);
      return;
    }
    if (!s.skip && whole && !whole.startsWith(BLOB)) foldLine(s, whole);
    s.carry = '';
    s.skip = false;
  });
  return s;
}

const LANE_RE = /^lane (\d+):\s*/i;
const later = (a, b) => (a == null ? b ?? null : b == null ? a : Math.max(a, b));
const ttlOf = (tier) => ({ ttlTier: tier || '1h', ttlMs: tier === '5m' ? 300000 : COLD_MS, ttlGuess: !tier });
const currentCall = (s) => { const open = Object.values(s.calls); return open.length ? { label: open[open.length - 1].label, at: open[open.length - 1].at } : null; };

// Order matters: a user stop or a main-loop notice wins over the finished flag. "failed" rests on the same notice
// with status failed: UNVERIFIED, no failed agent exists in the files (killed and stopped agents do).
function agentStatus(id, meta, s, ownerAlive, ended) {
  if (meta.stoppedByUser) return ['killed', 'stoppedByUser'];
  const note = ended.get(id);
  if (note) return [note === 'failed' ? 'failed' : 'killed', `task-notification ${note}`];
  if (meta.finished === true) return ['done', null];
  if (!ownerAlive) return ['killed', 'owner gone'];
  // An open tool call keeps the agent running however old the file is.
  if (!Object.keys(s.calls).length && s.lastKind === 'assistant' && s.stopReason === 'end_turn') return ['idle', null];
  return ['running', null];
}

function agentRow(id, a, meta, sessionId, sessionCwd, ownerAlive, ended) {
  const s = { ...newTranscript(), ...a.state };
  const [status, endReason] = agentStatus(id, meta, s, ownerAlive, ended);
  const desc = typeof meta.description === 'string' ? meta.description : '';
  const lane = LANE_RE.exec(desc);
  const kind = typeof meta.agentType === 'string' ? meta.agentType : '';
  const startedAt = s.first?.at ?? (num(a.mtimeMs) || 0);
  const over = status === 'done' || status === 'failed' || status === 'killed';
  const cwd = s.first?.cwd || '';
  // A worktree agent logs the parent session branch. The engine names its branch worktree-<dir name>.
  // shortcut: naming convention of the engine, not a contract. Upgrade to a git lookup if the name format changes.
  const wtName = /\/\.claude\/worktrees\/([^/]+)$/.exec(cwd)?.[1];
  const marked = meta.worktreeCleanlyRemoved !== undefined || cwd.includes('/.claude/worktrees/');
  return {
    id, sessionId, parentId: meta.parentAgentId || null, toolUseId: meta.toolUseId || null, depth: 0, orphan: false,
    name: desc.replace(LANE_RE, '') || kind || id, description: desc, kind, lane: lane ? Number(lane[1]) : null,
    status, endReason, model: meta.model || s.model || null, modelId: s.model, effort: meta.effort || null, isStar: false, route: null,
    tokens: s.tokens, cached: s.cached, ...ttlOf(s.tier), lastApiAt: s.lastApiAt, toolCount: s.toolCount, failCount: s.failCount,
    // The plugin flashes a failed call and a subagent's turn end (register.tsx:393,427). Event time; scan.js stamps when it is seen.
    flashAt: later(s.flashAt, status === 'running' ? null : s.lastAt),
    current: currentCall(s), last: s.last, reportWords: status === 'done' || status === 'failed' ? s.lastText : null,
    startedAt, endedAt: over ? s.lastAt ?? startedAt : null, lastActivityAt: s.lastAt ?? startedAt, sentToMain: s.sentToMain,
    // The running turn starts at turnStartedAt (null when the agent is not running). turnMs adds up the finished turns,
    // plus the open turn up to the last record when the agent ended inside it.
    turnStartedAt: status === 'running' ? s.turnAt ?? startedAt : null,
    turnMs: s.turnMs + (status !== 'running' && s.turnAt != null ? Math.max(0, (s.lastAt ?? s.turnAt) - s.turnAt) : 0),
    branch: wtName ? `worktree-${wtName}` : s.first?.gitBranch ?? null, cwd, worktree: Boolean(cwd) && cwd !== sessionCwd && (marked || !cwd.startsWith(`${sessionCwd}/`)), past: false,
  };
}

// Depth first from main. Siblings by lane (no lane last), then start. A parent that is not in the list: orphan,
// under main. A parent cycle: the first member found becomes an orphan root, so the walk ends.
function orderAgents(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const cmp = (a, b) => (a.lane ?? Infinity) - (b.lane ?? Infinity) || a.startedAt - b.startedAt || (a.id < b.id ? -1 : 1);
  const kids = new Map();
  const roots = [];
  for (const r of rows) {
    if (r.parentId && !byId.has(r.parentId)) r.orphan = true;
    if (!r.parentId || r.orphan) roots.push(r);
    else kids.set(r.parentId, [...(kids.get(r.parentId) || []), r]);
  }
  const out = [];
  const seen = new Set();
  const walk = (r, depth) => {
    seen.add(r.id);
    r.depth = depth;
    out.push(r);
    for (const c of (kids.get(r.id) || []).sort(cmp)) if (!seen.has(c.id)) walk(c, depth + 1);
  };
  roots.sort(cmp).forEach((r) => walk(r, 0));
  for (const r of [...rows].sort(cmp)) {
    if (seen.has(r.id)) continue;
    let x = r; // every ancestor of an unvisited row is unvisited, so the climb meets a row twice: a cycle member
    const path = new Set();
    while (!path.has(x.id)) { path.add(x.id); x = byId.get(x.parentId); }
    x.orphan = true;
    walk(x, 0);
  }
  return out;
}

// session: a link ({ key, terminal, sessionId, cwd, name, status }). main: foldTranscript state of the main jsonl.
// agents: [{ id, metaText, state, mtimeMs }]. ownerAlive: the Claude process is live. A bad meta skips that agent.
function buildSessionModel({ session: link, main = null, agents: list, ownerAlive = false } = {}) {
  const session = link || {};
  const agents = Array.isArray(list) ? list : [];
  const m = { ...newTranscript(), ...main };
  const sessionCwd = session.cwd || m.first?.cwd || '';
  // The notice about a depth-2 agent may sit in its parent's file, so read every state.
  const ended = new Map([...m.ended, ...agents.flatMap((a) => a?.state?.ended || [])]);
  const rows = [];
  for (const a of agents) {
    let meta;
    try { meta = JSON.parse(a?.metaText); } catch { continue; }
    const id = String(a?.id || '').replace(/^agent-/, ''); // the bare id, as meta.parentAgentId and the notices write it
    if (meta && typeof meta === 'object' && id) rows.push(agentRow(id, a, meta, session.sessionId, sessionCwd, ownerAlive, ended));
  }
  return {
    key: session.key ?? null, terminal: session.terminal ?? null, sessionId: session.sessionId ?? null,
    main: { sessionId: session.sessionId ?? null, name: session.name || '', model: m.model, status: session.status || 'idle', ...ttlOf(m.tier),
      lastApiAt: m.lastApiAt, branch: m.first?.gitBranch ?? null, cwd: sessionCwd, tokens: m.tokens, cached: m.cached,
      toolCount: m.toolCount, failCount: m.failCount, flashAt: m.flashAt ?? null, current: currentCall(m), last: m.last, startedAt: m.first?.at ?? null,
      turnStartedAt: m.turnAt, turnMs: m.turnMs },
    agents: orderAgents(rows),
  };
}

// ---- Board data: the row flash. Pure: the caller passes the clock. ----

// A row's flashAt above is the time of the event. The plugin's hook sees the event at once; the board reads it from a file up
// to a few seconds later (MIN_GAP_MS, SCAN_TIME_MS in scan.js). So the flash starts when a scan first sees a fresh event, and
// lasts the plugin's FLASH_MS from there. An event older than FRESH_MS (the files of a board that just started) does not flash.
// memo: Map key -> { src, at }, kept by the caller between scans. scope: one key space per session model.
const FRESH_MS = 5000;
function stampFlashes(memo, scope, model, now) {
  for (const r of [model.main, ...model.agents]) {
    if (r.flashAt == null) continue;
    const key = `${scope}\n${r === model.main ? '' : r.id}`;
    const m = memo.get(key);
    if (!m || m.src !== r.flashAt) memo.set(key, { src: r.flashAt, at: now - r.flashAt < FRESH_MS ? now : r.flashAt });
    r.flashAt = memo.get(key).at;
  }
  return model;
}

// ---- Board data 3: retention. Pure: the caller passes the clock. ----

const CLEARED_MAX = 500; // entries kept in agent-board.cleared
const PAST_MAX = 5; // past sessions kept per terminal in agent-board.past

const isEnded = (status) => status === 'done' || status === 'failed' || status === 'killed';
const rowKey = (r) => `${r.sessionId}/${r.id}`;
// R2: a cleared ended agent shows again once it has activity after the clear. Running and idle agents always show.
const isHidden = (r, cleared) => {
  const at = cleared[rowKey(r)];
  return at != null && isEnded(r.status) && !(r.lastActivityAt > at);
};
// Keeps the newest CLEARED_MAX entries.
const capCleared = (c) => {
  const e = Object.entries(c);
  return e.length <= CLEARED_MAX ? c : Object.fromEntries(e.sort((x, y) => y[1] - x[1]).slice(0, CLEARED_MAX));
};

// What the next scan needs to see a /clear: one entry per terminal.
const linkMemo = (links) => Object.fromEntries(links.map((l) => [l.terminal, { pid: l.pid, sessionId: l.sessionId, cwd: l.cwd, projectDir: l.projectDir }]));

// R3: the sessionId of a terminal changed and the pid is the same: that is a /clear. The old session becomes a past
// session of the terminal (newest first, at most PAST_MAX). A new pid is a new Claude process: no past (R4).
function rollPast({ prev = {}, links = [], past = {}, now }) {
  const out = { ...past };
  for (const l of links) {
    const p = prev[l.terminal];
    if (!p || p.pid !== l.pid || p.sessionId === l.sessionId) continue;
    const list = out[l.terminal] || [];
    if (list.some((e) => e.sessionId === p.sessionId)) continue; // the other board copy wrote it already
    out[l.terminal] = [{ sessionId: p.sessionId, cwd: p.cwd, projectDir: p.projectDir, endedAt: now }, ...list].slice(0, PAST_MAX);
  }
  return out;
}

// models: { [terminal]: session model } for the live sessions. pastModels: { [sessionId]: session model } for the
// entries of `past`, parsed once (a model with partial: true is not complete yet). terminals: the terminals that have
// a live Claude session now (default: the keys of models). cleared and past are the two persisted maps.
// R1 ended agents stay, R4 a terminal without a live session loses its past, R5 a complete past session without a
// visible agent leaves `past`. Returns { sessions, cleared, past }; sessions[terminal].agents = current rows, then
// the ended rows of the past sessions with past: true. The inputs are not changed.
function applyRetention({ models = {}, pastModels = {}, cleared = {}, past = {}, terminals } = {}) {
  const sessions = {};
  const outPast = {};
  for (const [terminal, model] of Object.entries(models)) {
    const agents = model.agents.filter((r) => !isHidden(r, cleared));
    const kept = [];
    for (const e of past[terminal] || []) {
      if (e.sessionId === model.sessionId) continue; // resumed: the session is current again
      const pm = pastModels[e.sessionId];
      if (!pm) { kept.push(e); continue; }
      const ended = orderAgents(pm.agents.filter((r) => isEnded(r.status)).map((r) => ({ ...r, past: true })));
      const show = ended.filter((r) => !isHidden(r, cleared));
      if (!show.length && !pm.partial) continue;
      kept.push(e);
      agents.push(...show);
    }
    if (kept.length) outPast[terminal] = kept.slice(0, PAST_MAX);
    sessions[terminal] = { ...model, agents };
  }
  for (const t of terminals || []) if (!(t in models) && past[t]) outPast[t] = past[t]; // live, not read yet
  return { sessions, cleared: capCleared(cleared), past: outPast };
}

// R2: marks every ended agent that shows for the terminal (current session and its past sessions) as cleared at now.
// state is the input of applyRetention. Returns the new { cleared, past }.
function clearEnded(state, terminal, now) {
  const first = applyRetention(state);
  const cleared = { ...state.cleared };
  for (const r of first.sessions[terminal]?.agents || []) if (isEnded(r.status)) cleared[rowKey(r)] = now;
  const { cleared: c, past } = applyRetention({ ...state, cleared, past: first.past });
  return { cleared: c, past };
}

// ss-3in.22. Routing records (route-hook, one JSON line per Agent call) -> Map toolUseId -> { star, route }.
// Bad lines and other versions are skipped; the last line of one toolUseId wins. Text that is not a string gives an empty map.
function parseRoutes(text) {
  const out = new Map();
  if (typeof text !== 'string') return out;
  for (const line of text.split('\n')) {
    let r;
    try { r = JSON.parse(line); } catch (e) { continue; }
    if (r?.v !== 1 || typeof r.toolUseId !== 'string' || !r.toolUseId) continue;
    out.set(r.toolUseId, { star: r.star === true, route: typeof r.reason === 'string' && r.reason ? r.reason : null });
  }
  return out;
}

// Sets isStar and route on each agent row whose toolUseId has a record. The model of the row stays the meta model.
function joinRoutes(agents, text) {
  const map = parseRoutes(text);
  if (!map.size) return agents;
  return agents.map((a) => { const r = a.toolUseId && map.get(a.toolUseId); return r ? { ...a, isStar: r.star, route: r.route } : a; });
}

export {
  parseRoutes, joinRoutes,
  projectDir,
  sessionsScript, parseSessionScan, isLiveSession, linkSessions,
  foldTranscript, buildSessionModel, toolLabel, stampFlashes, FRESH_MS,
  rollPast, linkMemo, applyRetention, clearEnded, isEnded, CLEARED_MAX, PAST_MAX,
  COLD_MS, SOON_MS, QUIET_MS, STATUS,
  statusInfo, sortAgents, groupBySpace, formatClock, cacheState, isQuiet, takeQuiet,
};
