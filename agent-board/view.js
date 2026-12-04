// Pure view model of the Herdr agent board list view (bead ss-3in.24). No Herdr imports, so plain node runs it.
// It draws nothing. The render bead (ss-3in.25) turns the result of buildBoard into elements.
// The clock is an argument everywhere: this file never reads the wall clock.
//
// INPUT  buildBoard(data, view, now)
//   data = { sessions: [raw], others: [AgentInfo] }
//     others   Herdr agents that are not Claude Code (codex, pi, ...). They pass through unchanged.
//     raw      one Claude Code terminal. The caller joins the three parts; adaptSession is the ONLY reader of their names:
//       agent  Herdr AgentInfo of the terminal: address, space_name, tab_name, title, status (working|blocked|done|idle),
//              seq, plus cwd and branch from panes() when the caller has them.
//       model  buildSessionModel(...) of logic.js { key, terminal, sessionId, main: MainRow, agents: AgentRow[] }, or null
//              when no session file is linked to the terminal yet (the block then has a main row and no cards).
//       seenAt ms when the Herdr agent last changed seq or status (main.js keeps this in this.seen), or null.
//   view = { hideDone: boolean | [row id], cleared: [row id], hidePast, open: [row id] }
//   now  ms
//
// ADAPTER  adaptSession(raw) -> { session, main, agents }. The view side names (all that the rest of this file reads):
//   session  terminal, sessionId, space_name, tab_name, title, status, seq, cwd, branch, name, hasModel
//   main     status (Herdr status, or 'running'/'idle'/'completed'/'blocked'), model (full id), cacheTtlMs, lastEventAt,
//            start (session start, null if unknown), since (turn start, only while working), ms (finished turns, added up), isDone, tool (label of the latest call), last[], isStar, route, flashAt
//   agent    id, parentId, isOrphan, description (raw, may start with "Lane N: "), name, status (running|idle|completed|
//            failed|killed|pending|waiting), endReason, model (full id), isStar, route, tokens, cached, tools, fails,
//            tool (label of the latest call), last[{label,start,end,isError}], reportWords, start, end, ms (finished turns, added up),
//            since (running turn start), lastEventAt, cacheTtlMs, branch (only for an agent in its own worktree),
//            isToMain, isPast, isDone (the turn ended), flashAt (the row flashes from then, FLASH_MS in term-lines.js)
//
// OUTPUT  { summary, spaces: [{ space, sessions: [{ session, main, notes, cards, footers, axis }], others }] }
//   Row    { id, raw, depth, pad, cont, kind, glyph, colorKey, name, mark, right, model, note, cache, isQuiet, run, edgeKey, isOpen }
//   Card   { id, heading, edgeKey, state, colorKey, what, gap, rows }
//   summary { counts: [{kind, n}], isEmpty, pastCount, footers: {star, skip, quiet}, axis: {t0, t1} | null }
//   colorKey is a theme() key, or a "#rrggbb" string for a lane color. The render does t[key] ?? key.
import { COLD_MS, SOON_MS, QUIET_MS, formatClock, groupBySpace } from './logic.js';

const LANE_RE = /^lane (\d+):\s*/i;
// Lane 1 to 5 in turn, then again from lane 1. Lane 5 is the theme foreground, not a fixed white.
const LANE_COLORS = ['#c08cff', '#5ce1e6', '#ff79e0', '#6aa6ff', 'foreground'];
const ENDED = ['completed', 'failed', 'killed'];
const KINDS = ['working', 'idle', 'failed', 'done'];
const FOOTER_TEXT = {
  star: '* model set by mod: click the row for why',
  skip: '✉ yellow: sent to main, not to its parent',
  quiet: `└ yellow: no tool call or return for ${formatClock(QUIET_MS)}`,
};

// ---- small helpers ----

// 'claude-sonnet-5-5' -> 'sonnet 5.5', 'claude-sonnet-4-20250514' -> 'sonnet 4', an alias ('haiku') as it is.
function short(model) {
  const m = model?.match(/(opus|sonnet|haiku|fable)(?:-(\d{1,2})(?!\d)(?:-(\d{1,2})(?!\d))?)?/);
  if (!m) return model?.replace(/^claude-/, '') ?? '';
  const version = [m[2], m[3]].filter((x) => x !== undefined).join('.');
  return version === '' ? m[1] : `${m[1]} ${version}`;
}

const bar = (share) => {
  const n = Math.min(5, Math.max(0, Math.ceil(share * 5)));
  return '▰'.repeat(n) + '▱'.repeat(5 - n);
};
const minutes = (ms) => `${Math.ceil(ms / 60000)}m`;

// One run on the shared axis [t0, t1] as w cells, at least one cell so a quick run still shows.
function laneCells(from, to, t0, t1, w) {
  const cell = Math.max(1, t1 - t0) / w;
  const a = Math.max(0, Math.min(w - 1, Math.floor((from - t0) / cell)));
  const b = Math.max(a, Math.min(w - 1, Math.ceil((to - t0) / cell) - 1));
  return ' '.repeat(a) + '▆'.repeat(b - a + 1) + ' '.repeat(w - 1 - b);
}

const laneOf = (description) => {
  const m = LANE_RE.exec(description || '');
  return m ? Number(m[1]) : null;
};
const laneColorKey = (n) => (n == null ? 'muted' : LANE_COLORS[(((n - 1) % LANE_COLORS.length) + LANE_COLORS.length) % LANE_COLORS.length]);

// Siblings: every lane stays together at the place of its first agent. Items carry .lane (number or null).
function byLane(sibs) {
  const rank = new Map(sibs.map((a) => [a, sibs.findIndex((b) => b === a || (a.lane != null && b.lane === a.lane))]));
  return [...sibs].sort((a, b) => rank.get(a) - rank.get(b));
}

// Nodes are { kind, kids: [node] }. kids is the full child list: a hidden child still counts.
const isDoneTree = (n) => n.kind === 'done' && n.kids.every(isDoneTree);
const isEndedTree = (n) => (n.kind === 'done' || n.kind === 'failed') && n.kids.every(isEndedTree);

// ---- row look ----

// status: running | idle | completed | failed | killed | pending | waiting | blocked (main only).
// s: the adapted record. coldMs: the cache TTL of that record.
function look(status, s, now, coldMs = COLD_MS) {
  const isLive = status === 'running' || status === 'idle';
  const isIdle = status === 'idle' || (status === 'running' && s.isDone === true);
  const end = s.endReason && s.endReason !== 'answer' ? s.endReason : undefined;
  const ms = (s.ms || 0) + (status === 'running' && !isIdle && s.since != null ? now - s.since : 0);
  const time = ms > 0 ? formatClock(ms) : '';
  const base = { note: null, cache: null, isQuiet: false };

  if (status === 'failed' || status === 'killed' || (end !== undefined && !isLive)) {
    return { ...base, kind: 'failed', glyph: '✗', colorKey: 'ansi1', right: end ?? status };
  }
  if (status === 'completed') return { ...base, kind: 'done', glyph: '✓', colorKey: 'done', right: time };
  if (status === 'running' && !isIdle) {
    const call = s.tool == null ? undefined : (s.last || [])[(s.last || []).length - 1];
    const isCalling = call?.start != null && call.end == null;
    const quiet = now - (isCalling ? call.start : (call?.end ?? s.since ?? now));
    const isQuiet = quiet >= QUIET_MS;
    const wait = call === undefined ? null : `${formatClock(quiet)}${isCalling ? '' : ' ago'}`;
    const text = s.tool ?? (isQuiet ? `no tool call · ${formatClock(quiet)}` : null);
    return { ...base, kind: 'working', glyph: '●', colorKey: 'working', right: time, cache: 'warm', isQuiet,
      note: text === null ? null : { text, wait, colorKey: isQuiet ? 'blocked' : 'muted' } };
  }
  if (isIdle) {
    if (s.lastEventAt == null) return { ...base, kind: 'idle', glyph: '○', colorKey: 'muted', right: time, note: { text: 'idle', wait: null, colorKey: 'muted' } };
    const left = coldMs - (now - s.lastEventAt);
    const colorKey = left < SOON_MS ? 'blocked' : 'muted';
    return { ...base, kind: 'idle', glyph: '○', colorKey, right: time,
      note: { text: left <= 0 ? 'idle · cache cold' : `idle · cache ${minutes(left)} left`, wait: null, colorKey },
      cache: left <= 0 ? `${bar(0)} cold` : `${bar(left / coldMs)} ${minutes(left)} left` };
  }
  if (status === 'blocked') return { ...base, kind: 'other', glyph: '!', colorKey: 'blocked', right: status };
  return { ...base, kind: 'other', glyph: '·', colorKey: 'muted', right: status };
}

// ---- the adapter: the only function that reads the names of the data lane (logic.js buildSessionModel) ----

// 'stoppedByUser' | 'task-notification killed' | 'owner gone' | null -> the short word the row shows.
const endText = (e) => (!e ? null : e === 'stoppedByUser' ? 'stopped' : e === 'owner gone' ? 'gone' : e.replace(/^task-notification /, ''));

const calls = (r) => (r.last || []).map((c) => ({ label: c.label, start: c.at ?? null, end: c.end ?? null, isError: c.isError === true }));
const latest = (r) => r.current?.label ?? (r.last?.length ? r.last[r.last.length - 1].label : null);

function adaptAgent(r) {
  const over = r.status === 'done' || r.status === 'failed' || r.status === 'killed';
  const start = r.startedAt ?? null;
  const end = over ? (r.endedAt ?? r.lastActivityAt ?? start) : null;
  return {
    id: r.id, parentId: r.parentId || null, isOrphan: r.orphan === true,
    description: r.description || '', name: r.description ? null : (r.name || null),
    status: r.status === 'done' ? 'completed' : r.status, endReason: endText(r.endReason),
    model: r.modelId || r.model || null, isStar: r.isStar === true, route: r.route ?? null,
    tokens: r.tokens || 0, cached: r.cached || 0, tools: r.toolCount || 0, fails: r.failCount || 0,
    tool: latest(r), last: calls(r), reportWords: r.reportWords ?? null,
    start, end, ms: r.turnMs || 0,
    since: r.turnStartedAt ?? null,
    lastEventAt: r.lastApiAt ?? r.lastActivityAt ?? null, cacheTtlMs: r.ttlMs || COLD_MS,
    branch: r.worktree === true ? (r.branch || null) : null,
    isToMain: r.sentToMain === true, isPast: r.past === true, isDone: r.status !== 'running', flashAt: r.flashAt ?? null,
  };
}

// Herdr status -> the status word that look() knows. 'done' means finished while unseen: a completed look.
const MAIN_STATUS = { working: 'running', idle: 'idle', done: 'completed', blocked: 'blocked' };

function adaptSession(raw) {
  const a = raw?.agent || {};
  const model = raw?.model || null;
  const m = model?.main || {};
  const seenAt = raw?.seenAt ?? null;
  const status = a.status || 'idle';
  const working = status === 'working';
  return {
    session: {
      terminal: a.address ?? model?.terminal ?? null, sessionId: model?.sessionId ?? null,
      space_name: a.space_name || '', tab_name: a.tab_name || '', title: a.title || '', status, seq: a.seq || 0,
      cwd: a.cwd || m.cwd || '', branch: a.branch ?? m.branch ?? null, name: m.name || '', hasModel: model !== null,
    },
    main: {
      status: MAIN_STATUS[status] ?? status, model: m.model ?? null, cacheTtlMs: m.ttlMs || COLD_MS,
      lastEventAt: m.lastApiAt ?? seenAt, since: working ? (m.turnStartedAt ?? seenAt) : null, start: m.startedAt ?? null, ms: m.turnMs || 0, isDone: !working,
      tool: latest(m), last: calls(m), tokens: m.tokens || 0, cached: m.cached || 0, tools: m.toolCount || 0, fails: m.failCount || 0,
      endReason: null, isStar: false, route: null, flashAt: m.flashAt ?? null,
    },
    agents: (model?.agents || []).map(adaptAgent),
  };
}

// ---- the board ----

function mainRow(session, m, now, open) {
  const l = look(m.status, m, now, m.cacheTtlMs);
  const id = `main:${session.terminal}`;
  return { id, raw: m, depth: 0, pad: '', cont: '', kind: l.kind, glyph: l.glyph, colorKey: l.colorKey, name: 'main', mark: '',
    right: l.right, model: short(m.model), note: l.note, cache: l.cache, isQuiet: l.isQuiet, run: null, edgeKey: 'muted', isOpen: open.has(id) };
}

// One session: its main row, its cards, and everything the summary needs. nodes = every roster-kept agent (hidden ones too).
function buildSession(rec, view, now) {
  const cleared = new Set(view.cleared);
  const open = new Set(view.open);
  const { session, agents } = rec;
  const kept = agents.filter((a) => !(cleared.has(a.id) && ENDED.includes(a.status)) && !(view.hidePast === true && a.isPast));
  const sorted = kept.map((a, i) => ({ a, i })).sort((x, y) => (x.a.start ?? 0) - (y.a.start ?? 0) || x.i - y.i).map((x) => x.a);
  const nodes = sorted.map((a) => {
    const l = look(a.status, a, now, a.cacheTtlMs);
    return { id: a.id, a, l, kind: l.kind, lane: laneOf(a.description), kids: [] };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let tops = [];
  for (const n of nodes) {
    const p = n.a.parentId && !n.a.isOrphan ? byId.get(n.a.parentId) : undefined;
    (p && p !== n ? p.kids : tops).push(n);
  }
  nodes.forEach((n) => { n.kids = byLane(n.kids); });
  tops = byLane(tops);
  // hideDone true hides every done tree, also one that ends later (the plugin, register.tsx:509). The board's button stores
  // an id list instead: only the trees done at the press hide, a row that ends later stays until the next press (ss-3in.42).
  const snap = Array.isArray(view.hideDone) ? new Set(view.hideDone) : null;
  const isHidden = (n) => (snap ? snap.has(n.id) : view.hideDone === true) && isDoneTree(n);

  const rows = [];
  const makeRow = (n, pad, cont, depth, edgeKey) => {
    const { a, l } = n;
    const r = { id: a.id, raw: a, depth, pad, cont, kind: l.kind, glyph: l.glyph, colorKey: l.colorKey,
      name: (a.name ?? (pad === '' ? a.description.replace(LANE_RE, '') : a.description)) || a.description || a.id,
      mark: pad !== '' && a.isToMain ? '✉ ' : '', right: l.right, model: short(a.model) + (a.isStar ? '*' : ''),
      note: l.note, cache: l.cache, isQuiet: l.isQuiet, run: null, edgeKey, isOpen: open.has(a.id) };
    rows.push(r);
    return r;
  };

  const shownTops = tops.filter((n) => !isHidden(n));
  const cards = shownTops.map((n, i) => {
    const edgeKey = laneColorKey(n.lane);
    const body = [];
    const walk = (p, pad, depth) => {
      const shown = p.kids.filter((k) => !isHidden(k));
      shown.forEach((k, j) => {
        const last = j === shown.length - 1;
        const cont = pad + (last ? '  ' : '│ ');
        body.push(makeRow(k, pad + (last ? '└ ' : '├ '), cont, depth, edgeKey));
        walk(k, cont, depth + 1);
      });
    };
    const top = makeRow(n, '', '', 0, edgeKey);
    walk(n, '  ', 1);
    const inside = body.length;
    const branch = shownTops.find((b) => b.lane === n.lane && b.a.branch)?.a.branch;
    const prev = shownTops[i - 1];
    const heading = n.lane == null || prev?.lane === n.lane ? null
      : { lane: n.lane, text: branch ? `Lane ${n.lane} · ${branch}` : `Lane ${n.lane}`, colorKey: edgeKey };
    const what = [n.a.isPast && 'before /clear', inside > 0 && `${inside} agent${inside === 1 ? '' : 's'} inside`, n.a.isToMain && '✉ sent to main'].filter(Boolean);
    return { id: n.id, heading, edgeKey, state: n.kind === 'other' ? n.a.status : n.kind, colorKey: n.l.colorKey, what, gap: inside > 0, rows: [top, ...body] };
  });

  // The axis counts the shown rows only, so a hidden row never moves it.
  const spans = rows.filter((r) => r.raw.start != null)
    .map((r) => [r, r.raw.start, r.kind === 'working' ? Math.max(r.raw.start, now) : Math.max(r.raw.start, r.raw.end ?? r.raw.lastEventAt ?? r.raw.start)]);
  spans.forEach(([r, from, to]) => { r.run = { from, to }; });
  const axis = spans.length ? { t0: Math.min(...spans.map((s) => s[1])), t1: Math.max(...spans.map((s) => s[2])) } : null;

  const main = mainRow(session, rec.main, now, open);
  const notes = session.hasModel ? [] : ['no session file linked to this terminal'];
  const footers = {
    star: rows.some((r) => r.raw.isStar),
    skip: rows.some((r) => r.depth > 0 && r.raw.isToMain),
    quiet: main.isQuiet || rows.some((r) => r.isQuiet),
  };
  return { block: { session, main, notes, cards, footers, axis }, nodes, pastCount: agents.filter((a) => a.isPast).length };
}

const withDefaults = (view) => ({ hideDone: false, cleared: [], hidePast: false, open: [], ...view });

function buildBoard(data, view, now) {
  const v = withDefaults(view);
  const recs = (data?.sessions || []).map(adaptSession);
  const others = data?.others || [];
  const built = new Map(recs.map((rec) => [rec.session, buildSession(rec, v, now)]));
  const spaces = groupBySpace([...recs.map((r) => r.session), ...others]).map((g) => ({
    space: g.space,
    sessions: g.agents.filter((x) => built.has(x)).map((x) => built.get(x).block),
    others: g.agents.filter((x) => !built.has(x)),
  }));

  const all = [...built.values()];
  const nodes = all.flatMap((b) => b.nodes);
  const counts = KINDS.map((kind) => ({ kind, n: nodes.filter((n) => n.kind === kind).length })).filter((c) => c.n > 0);
  const axes = all.map((b) => b.block.axis).filter(Boolean);
  const summary = {
    counts, isEmpty: counts.length === 0, pastCount: all.reduce((n, b) => n + b.pastCount, 0),
    footers: { star: all.some((b) => b.block.footers.star), skip: all.some((b) => b.block.footers.skip), quiet: all.some((b) => b.block.footers.quiet) },
    axis: axes.length ? { t0: Math.min(...axes.map((x) => x.t0)), t1: Math.max(...axes.map((x) => x.t1)) } : null,
  };
  return { summary, spaces };
}

// The ids for the clear button: every kept agent whose whole tree has ended (done or failed), at any depth.
function endedTreeIds(data, view, now) {
  const v = withDefaults(view);
  return (data?.sessions || []).map(adaptSession)
    .flatMap((rec) => buildSession(rec, v, now).nodes.filter(isEndedTree).map((n) => n.id));
}

// The ids of the shown done trees (a done row whose rows below it in its card are all done): what hide done hides at a press.
function doneTreeIds(model) {
  return model.spaces.flatMap((g) => g.sessions).flatMap((b) => b.cards.flatMap((c) => c.rows.filter((r, i) => {
    if (r.kind !== 'done') return false;
    for (let j = i + 1; j < c.rows.length && c.rows[j].depth > r.depth; j++) if (c.rows[j].kind !== 'done') return false;
    return true;
  }).map((r) => r.id)));
}

export {
  buildBoard, adaptSession, endedTreeIds, doneTreeIds, look, short, bar, laneCells, laneOf, laneColorKey, byLane,
  isDoneTree, isEndedTree, FOOTER_TEXT, LANE_COLORS,
};
