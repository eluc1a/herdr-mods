// list-view.js (the copy of the /board pane) draws with gpui-kit, which only Herdr has. These tests load it against a recording stand-in for the kit.
// The stand-in rejects a method name that gpui-kit.d.ts does not declare, so a typo fails here and not in the owner's window.
// It proves the structure and the text of the render. It proves nothing about layout, colors or QuickJS: only the owner's live check does.
import test from 'node:test';
import assert from 'node:assert';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as V from './view.js';
import { boardLines, lineText } from './term-lines.js';
import { colsFor } from './term-style.js';

const HOUR = 3600000;
const mac = { skip: process.platform !== 'darwin' };
const dts = fileURLToPath(new URL('./gpui-kit.d.ts', import.meta.url));
// null when the declaration file is not there (it is generated, not tracked): the names are then not checked.
globalThis.__kitMethods = existsSync(dts) ? new Set([...readFileSync(dts, 'utf8').matchAll(/^\s+([a-z_][a-z_0-9]*)[<(]/gm)].map((m) => m[1])) : null;

const KIT = `
const known = globalThis.__kitMethods;
const node = (kind) => {
  const n = { kind, kids: [], calls: [] };
  const p = new Proxy(n, { get(t, name) {
    if (name in t) return t[name];
    if (typeof name === 'symbol' || name === 'click') return undefined; // click is the stored on_click handler, never a kit method
    return (...args) => {
      if (known && !known.has(name)) throw new Error('gpui-kit has no method ' + name);
      if (name === 'child') t.kids.push(args[0]);
      else if (name === 'children') t.kids.push(...args[0]);
      else if (name === 'when') { if (args[0]) args[1](p); }
      else if (name === 'on_click') t.click = args[0];
      else t.calls.push([name, ...args]);
      return p;
    };
  } });
  return p;
};
export const div = () => node('div');
export const v_flex = () => node('v_flex');
export const h_flex = () => node('h_flex');
export const Input = { new: (state) => { const n = node('input'); n.state = state; return n; } };
export class View {}
export const run = (...a) => { (globalThis.__rec ??= []).push(['run', ...a]); };
export const notify = (...a) => { (globalThis.__rec ??= []).push(['notify', ...a]); };
export const closeOverlay = (...a) => { (globalThis.__rec ??= []).push(['closeOverlay', ...a]); };
export const props = () => globalThis.__props ?? {};
export const focused = () => globalThis.__focused ?? null;
export const hc = async (args) => { (globalThis.__rec ??= []).push(['hc', args]); return globalThis.__hc ?? { code: 0, stdout: '', stderr: '' }; };
`;
const STUBS = ['gpui-kit', 'gpui-base', 'herdr'];
registerHooks({
  resolve: (s, c, next) => (STUBS.includes(s) ? { url: `stub:${s}`, shortCircuit: true } : next(s, c)),
  load: (url, c, next) => (url.startsWith('stub:') ? { format: 'module', shortCircuit: true, source: KIT } : next(url, c)),
});
const { renderBoard } = await import('./list-view.js');

// ---- builders (data lane shapes, as in view.test.js) ----
const mainData = (o = {}) => ({
  sessionId: 'sid', name: '', model: 'claude-opus-5-5', status: 'busy', ttlTier: '1h', ttlMs: HOUR, ttlGuess: false,
  lastApiAt: null, branch: null, cwd: '/w', tokens: 0, cached: 0, toolCount: 0, failCount: 0, current: null, last: [], startedAt: null, ...o,
});
const agentData = (id, o = {}) => ({
  id, sessionId: 'sid', parentId: null, depth: 0, orphan: false, name: id, description: id, status: 'running', endReason: null,
  model: 'sonnet', modelId: 'claude-sonnet-5-5', isStar: false, route: null, tokens: 0, cached: 0, ttlMs: HOUR, lastApiAt: null,
  toolCount: 0, failCount: 0, current: null, last: [], startedAt: 0, endedAt: null, lastActivityAt: 0, sentToMain: false,
  branch: null, worktree: false, past: false, ...o,
});
const herdr = (address, o = {}) => ({
  address, pane: `p-${address}`, space_name: 'alpha', tab_name: 'tab', status: 'idle', app: 'claude-code', title: 'a title', seq: 1, cwd: '/home/me/proj', branch: 'dev', ...o,
});
const sess = (address, agents = [], o = {}) => ({
  agent: herdr(address, o.agent),
  model: o.model === null ? null : { key: address, terminal: address, sessionId: `s-${address}`, main: mainData(o.main), agents },
  seenAt: o.seenAt ?? null,
});

const T = new Proxy({}, { get: (_, k) => `<${String(k)}>` });
const ctx = (o = {}) => ({
  t: T, now: 60000, view: { mode: 'list', hideDone: false, hidePast: false, open: [] }, motion: true, overlay: false, width: 320,
  setView() {}, focus() {}, openBoard() {}, clearEnded() {}, ...o,
});
const draw = (data, o = {}) => {
  const c = ctx(o);
  return renderBoard(V.buildBoard(data, c.view, c.now), c);
};
const walk = (n, f) => { if (n && typeof n === 'object') { f(n); n.kids.forEach((k) => walk(k, f)); } };
const texts = (n) => { const out = []; walk(n, (x) => x.kids.forEach((k) => { if (typeof k !== 'object') out.push(String(k)); })); return out; };
const calls = (n, name) => { const out = []; walk(n, (x) => x.calls.forEach((c) => { if (c[0] === name) out.push(c.slice(1)); })); return out; };
const ids = (n) => calls(n, 'id').map((c) => c[0]);

const lanes = [
  agentData('a1', { description: 'Lane 1: build it', startedAt: 10000, lastActivityAt: 50000 }),
  agentData('a2', { description: 'Lane 1: build more', parentId: 'a1', startedAt: 20000, status: 'done', endedAt: 40000, isStar: true }),
  agentData('a3', { description: 'Lane 2: check it', startedAt: 30000, status: 'failed', endedAt: 45000, endReason: 'error' }),
];
const full = () => ({
  sessions: [sess('t1', lanes, { agent: { status: 'working' }, main: { cwd: '/w' } }), sess('t2', [], { model: null })],
  others: [{ ...herdr('t3', { app: 'codex', status: 'working' }), seenAt: 1000 }],
});


const byId = (n, id) => { let hit; walk(n, (x) => { if (x.calls.some((c) => c[0] === 'id' && c[1] === id)) hit = x; }); return hit; };
const clickCtx = (did = {}, o = {}) => ctx({ focus: (t) => (did.focused ??= []).push(t), setView: (p, cx) => (did.patches ??= []).push([p, typeof cx?.stop_propagation]), ...o });
const drawWith = (data, did, o = {}) => { const c = clickCtx(did, o); return renderBoard(V.buildBoard(data, c.view, c.now), c); };
const one = () => ({ sessions: [sess('t1', lanes, { agent: { status: 'working' } })], others: [] });
function click(tree, id) {
  const el = byId(tree, id);
  assert.ok(el, `no element ${id}`);
  assert.equal(typeof el.click, 'function', `${id} has no click`);
  const did = { stops: 0, rec: [] };
  globalThis.__rec = [];
  el.click({ click_count: 1 }, { stop_propagation() { did.stops += 1; }, notify() {} });
  did.rec = globalThis.__rec;
  return did;
}
// The index of the line that holds this text, from the lines the view draws.
const lineOf = (data, text, o = {}) => {
  const c = ctx(o);
  const { head, body } = boardLines(V.buildBoard(data, c.view, c.now), { cols: colsFor(c.width - 10, 10), now: c.now, motion: c.motion });
  return body.findIndex((l) => lineText(l).includes(text));
};

test('1 render: monospace, the plugin background, no card borders, no title, the text of the plugin lines', () => {
  const tree = draw(full());
  const all = texts(tree);
  for (const want of ['main', 'Lane 1', 'Lane 2', '1 working', V.FOOTER_TEXT.star]) {
    assert.ok(all.some((x) => x.includes(want)), `missing text: ${want}`);
  }
  assert.ok(!all.includes('Agent board'), 'the plugin has no title line');
  assert.ok(calls(tree, 'font_family').some((c) => c[0] === 'Menlo'));
  assert.ok(calls(tree, 'bg').some((c) => c[0] === '#141019'));
  assert.equal(calls(tree, 'rounded').filter((c) => c[0] > 4).length, 0, 'no rounded cards');
  assert.ok(!all.some((x) => x.includes('proj') || x.includes('a title')), 'no repo, branch or terminal title lines');
});

test('2 render: a terminal without a model still draws main; nothing is invented for a missing time', () => {
  const tree = draw({ sessions: [sess('t1', [], { agent: { status: 'working' }, seenAt: null, model: null })], others: [] });
  const all = texts(tree);
  assert.ok(all.some((x) => x.startsWith('main')));
  assert.ok(all.includes('no subagents yet'));
});

test('3 render: diagram mode keeps the summary and the buttons, and drops the list lines and the footnotes', () => {
  const tree = draw(full(), { view: { mode: 'diagram', hideDone: false, hidePast: false, open: [] } });
  const all = texts(tree);
  assert.ok(all.some((x) => x.includes('working')) && all.includes('List'));
  assert.ok(!all.some((x) => x.includes('model set by mod')));
});

test('4 buttons: every action is a bordered button with the bar labels; Clear done has the red border; no hot keys; the overlay has no open button', () => {
  const tree = draw(full(), { width: 900 });
  const label = (id, t = tree) => byId(t, id).kids[0];
  const ids = ['view-0', 'view-1', 'scope-0', 'scope-1', 'open-board', 'close-board', 'show-done', 'show-past', 'clear-done', 'handoff', 'font'];
  assert.deepEqual(ids.map((id) => label(id)), ['List', 'Diagram', 'This terminal', 'All terminals', 'open', 'close', '✓ Done', '✓ Past', 'Clear done', 'Handoff', 'Aa']);
  for (const id of ids) assert.ok(byId(tree, id).calls.some((c) => c[0] === 'border'), `${id} has a border`);
  assert.ok(byId(tree, 'clear-done').calls.some((c) => c[0] === 'border_color' && c[1] === '#ff8f9b'), 'Clear done: red border');
  assert.equal(byId(tree, 'font-size'), undefined, 'the font panel is closed');
  assert.equal(byId(tree, 'motion'), undefined, 'motion is not in the bar');
  let hot = 0; walk(tree, (n) => { if (n.calls.some((c) => c[0] === 'on_key_down')) hot += 1; });
  assert.equal(hot, 0);
  const ov = draw(full(), { width: 900, overlay: true, view: { mode: 'list', hideDone: ['a2'], hidePast: false, open: [] } });
  assert.equal(byId(ov, 'open-board'), undefined);
  assert.equal(label('show-done', ov), '  Done', 'hidden done rows: no check mark, same width');
});

test('5 render: motion on draws a frames spinner, motion off a static glyph', () => {
  const data = { sessions: [sess('t1', lanes, { agent: { status: 'working' } })], others: [] };
  assert.ok(calls(draw(data), 'frames').length > 0);
  assert.equal(calls(draw(data, { motion: false }), 'frames').length, 0);
});

test('6 render: every run is as wide as its characters (7.2246 px a cell), so a fallback glyph cannot move a line', () => {
  const tree = draw(one());
  const inBar = new Set(); walk(byId(tree, 'bar'), (x) => inBar.add(x)); // the buttons have their own fixed widths (test 4b)
  const widths = []; walk(tree, (x) => { if (!inBar.has(x)) x.calls.forEach((c) => { if (c[0] === 'w' && typeof c[1] === 'number') widths.push(c[1]); }); });
  assert.ok(widths.length > 20 && widths.every((x) => Math.abs(x / 7.2246 - Math.round(x / 7.2246)) < 1e-9));
});

// ---- font: configurable, measured cells (ss-3in.46) ----

const JB = { family: 'JetBrains Mono', cell: 7.2, line: 16 };

test('E1 font: a stored choice is checked; the label keeps the button width; the column count uses the cell of the font', async () => {
  const { fontOf, parseFonts, DEFAULT_FONT, colsFor: cols } = await import('./term-style.js');
  assert.deepEqual(fontOf(JB), { ...JB, size: 12 }, 'a value saved before the size buttons reads as 12 px');
  for (const bad of [undefined, null, true, 'Menlo', { family: '' }, { family: 'X', cell: 0, line: 14 }, { family: 'X', cell: 7, line: 900 }]) assert.equal(fontOf(bad), DEFAULT_FONT);
  assert.deepEqual(parseFonts(JSON.stringify([JB, { family: 'Bad', cell: -1, line: 14 }])), [{ ...JB, size: 12 }]);
  assert.deepEqual(parseFonts('{}'), []);
  assert.throws(() => parseFonts('not json'));
  assert.equal(cols(400, 10, 6), Math.floor(380 / 6));
});

test('E2 font: both views draw in the chosen font on its own cells and rows; the bar keeps Menlo and every button place', () => {
  const want = places(draw(full(), { width: 600 }));
  for (const mode of ['list', 'diagram']) {
    const tree = draw(full(), { font: JB, width: 600, view: { mode, hideDone: false, hidePast: false, open: [] } });
    assert.equal(tree.calls.find((c) => c[0] === 'font_family')[1], 'JetBrains Mono');
    const rows = textRows(tree);
    assert.ok(rows.length > 3);
    for (const r of rows) {
      for (const [t, w] of r.runs) assert.ok(Math.abs(w - t.length * 7.2) < 1e-9 || t === '', `${mode}: run "${t}" on 7.2 px cells`);
      if (/[│╭╮╰╯┐┘]/.test(r.runs.map((x) => x[0]).join(''))) assert.ok(r.w + 30 <= 600 + 1e-6, `${mode}: a box row fits`);
    }
    assert.ok(calls(tree, 'h').some((c) => c[0] === 16), `${mode}: rows are 16 px`);
    assert.deepEqual(places(tree), want, `${mode}: no button moved`);
    assert.ok(calls(barOf(tree), 'font_family').every((c) => c[0] === 'Menlo'));
  }
});

test('E3 font: a bordered button opens the list under the bar; each family in its own font; a pick stores it', () => {
  const did = { cx: [], picks: [] };
  const o = { toggleFonts: (cx) => did.cx.push(typeof cx?.notify), setFont: (f, cx) => did.picks.push([f.family, typeof cx?.notify]) };
  const tree = draw(full(), o);
  const b = byId(tree, 'font');
  assert.equal(b.kids[0], 'Aa');
  assert.ok(b.calls.some((c) => c[0] === 'border'));
  assert.ok(!b.calls.some((c) => c[0] === 'bg'), 'closed: Aa not filled');
  click(tree, 'font');
  assert.deepEqual(did.cx, ['function']);
  assert.equal(byId(tree, 'font-list'), undefined, 'closed: no list');
  const measuring = draw(full(), { ...o, fontMenu: true, fonts: { list: null, error: null } });
  assert.ok(byId(measuring, 'font').calls.some((c) => c[0] === 'bg'), 'open: Aa filled');
  assert.ok(texts(measuring).includes('measuring the monospaced fonts…'));
  assert.equal(measuring.kids[1], byId(measuring, 'font-pick'), 'the field and the list sit right under the bar');
  assert.deepEqual(places(measuring), places(tree), 'the open list moves no button');
  const open = draw(full(), { ...o, fontMenu: true, fonts: { list: [{ family: 'Menlo', cell: 7.2246, line: 14 }, JB], error: null } });
  assert.ok(byId(open, 'font-1').calls.some((c) => c[0] === 'font_family' && c[1] === 'JetBrains Mono'));
  assert.ok(byId(open, 'font-0').calls.some((c) => c[0] === 'border_color' && c[1] === '#ffb055'), 'the current font is lit');
  assert.ok(byId(open, 'font-1').calls.some((c) => c[0] === 'border'));
  click(open, 'font-1');
  assert.deepEqual(did.picks, [['JetBrains Mono', 'function']]);
  assert.ok(texts(draw(full(), { ...o, fontMenu: true, fonts: { list: null, error: 'osascript exit 1' } })).includes('fonts: osascript exit 1'));
});

test('E5 font list: 40 fonts give 40 reachable entries in a scroll area of definite height; the current font is first and marked', async () => {
  const { currentFirst } = await import('./buttons-state.js');
  const list = Array.from({ length: 40 }, (_, i) => ({ family: `Mono ${String(i).padStart(2, '0')}`, cell: 7.2, line: 14 }));
  list[31] = { family: 'Menlo', cell: 7.2246, line: 14 };
  const picks = [];
  const tree = draw(full(), { fontMenu: true, fonts: { list, error: null }, setFont: (f) => picks.push(f.family), toggleFonts() {} });
  const panel = byId(tree, 'font-list');
  const names = (c) => panel.calls.filter((x) => x[0] === c);
  assert.ok(names('overflow_y_scrollbar').length === 1 && names('h').length === 1, 'scrolls inside a definite height');
  assert.equal(names('max_h').length, 0, 'no max_h: it clipped at 10 rows with nothing to scroll');
  assert.equal(names('h')[0][1], 10 * 24, '10 rows show at a time');
  assert.equal(panel.kids.length, 40);
  for (let i = 0; i < 40; i++) { click(tree, `font-${i}`); }
  assert.deepEqual([...picks].sort(), list.map((f) => f.family).sort(), 'every font can be picked');
  assert.equal(picks[0], 'Menlo', 'the current font is first');
  assert.equal(byId(tree, 'font-0').kids[0], '✓ Menlo');
  assert.deepEqual(currentFirst(list, 'none'), list);
  assert.deepEqual(places(tree), places(draw(full())), 'the open list moves no button');
});

test('E6 font search: a case-insensitive part of the name filters; empty shows all; the field and the list keep their place', async () => {
  const { fontMatch } = await import('./buttons-state.js');
  const list = ['Menlo', 'JetBrains Mono', 'JetBrainsMono Nerd Font', 'Hack', 'Fira Code'].map((family) => ({ family, cell: 7.2, line: 14 }));
  const fam = (q) => fontMatch(list, q).map((f) => f.family);
  assert.deepEqual(fam(''), fam(undefined));
  assert.equal(fam('   ').length, 5);
  assert.deepEqual(fam('jetbrains'), ['JetBrains Mono', 'JetBrainsMono Nerd Font']);
  assert.deepEqual(fam('MONO'), ['JetBrains Mono', 'JetBrainsMono Nerd Font']);
  assert.deepEqual(fam(' code '), ['Fira Code']);
  assert.deepEqual(fam('zzz'), []);
  const input = { fake: true };
  const at = (q) => draw(full(), { fontMenu: true, fonts: { list, error: null }, fontInput: input, fontQuery: q, setFont() {}, toggleFonts() {} });
  const all = at('');
  const pick = byId(all, 'font-pick');
  assert.equal(pick.kids[0], byId(all, 'font-size'), 'the size buttons come first');
  assert.equal(pick.kids[1].kind, 'input', 'the field is above the list');
  assert.equal(pick.kids[1].state, input);
  assert.ok(pick.kids[1].calls.some((c) => c[0] === 'border_1'), 'the field has a border');
  assert.equal(byId(all, 'font-list').kids.length, 5);
  const jb = at('jet');
  assert.deepEqual(byId(jb, 'font-list').kids.map((k) => k.kids[0]), ['JetBrains Mono', 'JetBrainsMono Nerd Font']);
  assert.ok(texts(at('zzz')).includes('no font matches "zzz"'));
  const h = (t) => byId(t, 'font-list').calls.find((c) => c[0] === 'h')[1];
  assert.equal(h(jb), h(all), 'a filter keeps the list height');
  assert.deepEqual(places(jb), places(draw(full())), 'no button moved');
  let keys = 0; walk(jb, (n) => { if (n.calls.some((c) => c[0] === 'on_key_down')) keys += 1; });
  assert.equal(keys, 0, 'no key actions');
});

// ---- font size (ss-3in.46, owner: "I want to be able to change the font size") ----

test('F1 size: cell and line follow the size from the 12 px measure; old saved values read as 12; the range is 9 to 20', async () => {
  const { fontOf, sizedFont, DEFAULT_FONT, SIZE_MIN, SIZE_MAX } = await import('./term-style.js');
  assert.deepEqual([SIZE_MIN, SIZE_MAX], [9, 20]);
  const menlo = (size) => sizedFont(fontOf({ family: 'Menlo', cell: 7.2246, line: 14, size }));
  assert.deepEqual(menlo(9), { family: 'Menlo', cell: 7.2246 * (9 / 12), line: 11, size: 9 });
  assert.deepEqual(menlo(12), { family: 'Menlo', cell: 7.2246, line: 14, size: 12 }, '12 px: the plugin numbers exactly');
  assert.deepEqual(menlo(20), { family: 'Menlo', cell: 7.2246 * (20 / 12), line: 23, size: 20 });
  assert.deepEqual(sizedFont(fontOf({ family: 'Inconsolata Nerd Font Mono', cell: 6, line: 13 })), { family: 'Inconsolata Nerd Font Mono', cell: 6, line: 13, size: 12 }, 'the owner\'s saved value');
  assert.equal(fontOf({ ...JB, size: 40 }).size, 20);
  assert.equal(fontOf({ ...JB, size: 2 }).size, 9);
  assert.equal(fontOf({ ...JB, size: 'big' }).size, 12);
  assert.deepEqual(sizedFont(DEFAULT_FONT), DEFAULT_FONT);
});

test('F2 size buttons: "−", the size, "+" above the search field, fixed widths; disabled at the ends; no bar button moves', () => {
  const sizes = [];
  const o = (size) => ({ font: { family: 'Menlo', cell: 7.2246 * size / 12, line: Math.round(14 * size / 12), size }, fontMenu: true, fonts: { list: [], error: null },
    setFontSize: (s, cx) => sizes.push([s, typeof cx?.notify]), toggleFonts() {}, setFont() {} });
  const t = draw(full(), o(12));
  const row = byId(t, 'font-size');
  assert.deepEqual(row.kids.map((k) => (k.calls.find((c) => c[0] === 'id') || [])[1] ?? k.kids[0] ?? 'space'), ['font-smaller', '12 px', 'font-bigger', 'space', 'motion']);
  for (const id of ['font-smaller', 'font-bigger']) assert.ok(byId(t, id).calls.some((c) => c[0] === 'border'), `${id} has a border`);
  const widths = (tree) => byId(tree, 'font-size').kids.map((k) => k.calls.find((c) => c[0] === 'w')?.[1]);
  click(t, 'font-smaller'); click(t, 'font-bigger');
  assert.deepEqual(sizes, [[11, 'function'], [13, 'function']]);
  const lo = draw(full(), o(9)), hi = draw(full(), o(20));
  assert.equal(byId(lo, 'font-smaller').click, undefined, '9 px: smaller is disabled');
  assert.equal(typeof byId(lo, 'font-bigger').click, 'function');
  assert.equal(byId(hi, 'font-bigger').click, undefined, '20 px: bigger is disabled');
  assert.deepEqual(widths(lo), widths(t)); assert.deepEqual(widths(hi), widths(t));
  for (const tree of [t, lo, hi]) assert.deepEqual(places(tree), places(draw(full())), 'no bar button moved');
});

test('F3 size: both views draw at the size on scaled cells; a narrow board at 20 px still closes every box inside it', async () => {
  const { sizedFont, fontOf, designPx } = await import('./term-style.js');
  for (const size of [9, 12, 20]) {
    const font = sizedFont(fontOf({ family: 'Menlo', cell: 7.2246, line: 14, size }));
    for (const [logical, zoom] of [[480, 1.2], [691, 1.2], [1400, 1]]) {
      const width = designPx(logical, zoom);
      for (const mode of ['list', 'diagram']) {
        const tree = draw(full(), { font, width, view: { mode, hideDone: false, hidePast: false, open: ['a1'] } });
        assert.equal(tree.calls.find((c) => c[0] === 'text_size')[1], size);
        const rows = textRows(tree);
        assert.ok(rows.length > 3);
        for (const r of rows.filter((x) => mode === 'diagram' || /[│╭╮╰╯]/.test(x.runs.map((y) => y[0]).join('')))) {
          assert.ok((r.w + 30) * zoom <= logical + 1e-6, `${mode} ${size} px, ${logical} px zoom ${zoom}: a row of ${r.w} px runs past the board`);
          for (const [t, w] of r.runs) assert.ok(Math.abs(w - t.length * font.cell) < 1e-9 || t === '', `${mode} ${size} px: run "${t}" off its cells`);
        }
        assert.ok(calls(tree, 'h').some((c) => c[0] === font.line), `${mode} ${size} px: rows are ${font.line} px`);
      }
    }
  }
});

test('E4 font: the measure script keeps Menlo at 7.2246 px, drops a proportional family and an unknown name (osascript, this Mac)', mac, async () => {
  const { FONT_SCRIPT, parseFonts } = await import('./term-style.js');
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', FONT_SCRIPT, 'Menlo', 'Helvetica', 'No Such Font Here'], { encoding: 'utf8' });
  assert.deepEqual(parseFonts(out), [{ family: 'Menlo', cell: 7.2246, line: 14, size: 12 }]);
});

// ---- scope: only the board of the terminal the owner is in (ss-3in.47) ----

test('D1 scope: a segmented control This terminal | All terminals; the chosen half is filled and has no click; a click writes the shared scope', () => {
  const did = {};
  const tree = drawWith(full(), did, { width: 900 });
  assert.deepEqual([byId(tree, 'scope-0').kids[0], byId(tree, 'scope-1').kids[0]], ['This terminal', 'All terminals']);
  assert.equal(byId(tree, 'scope-1').click, undefined, 'all terminals is chosen');
  assert.ok(byId(tree, 'scope-1').calls.some((c) => c[0] === 'bg'));
  click(tree, 'scope-0');
  const on = drawWith(full(), did, { width: 900, view: { mode: 'list', hideDone: false, hidePast: false, open: [], scope: 'terminal' } });
  assert.equal(byId(on, 'scope-0').click, undefined);
  click(on, 'scope-1');
  assert.deepEqual(did.patches.map((p) => p[0]), [{ scope: 'terminal' }, { scope: 'all' }]);
});

test('D2 scope: the data of one terminal; the focus of a mod pane keeps the last terminal; no agent there: one note line', async () => {
  const { scopeData, hereOf } = await import('./buttons-state.js');
  const { NO_HERE } = await import('./list-view.js');
  const data = full();
  const only = (t) => { const d = scopeData(data, t); return [...d.sessions.map((x) => x.agent.address), ...d.others.map((x) => x.address)]; };
  assert.deepEqual(only('t1'), ['t1']);
  assert.deepEqual(only('t3'), ['t3'], 'a Herdr agent that is not Claude Code');
  assert.deepEqual(only('zz'), []);
  assert.equal(hereOf('t1', null), 't1', 'the board pane itself has no terminal');
  assert.equal(hereOf('t1', 't2'), 't2', 'the board follows the focus');
  assert.equal(hereOf(undefined, null), null);
  const view = { mode: 'list', hideDone: false, hidePast: false, open: [], scope: 'terminal' };
  const one1 = texts(draw(scopeData(data, 't1'), { view }));
  assert.ok(one1.some((x) => x.includes('main')) && !one1.some((x) => x.includes('codex')), 'only t1');
  assert.ok(texts(draw(scopeData(data, 'zz'), { view })).includes(NO_HERE));
  assert.ok(!texts(draw(data)).includes(NO_HERE), 'all terminals: no note');
});

// ---- done rows stay until a press (ss-3in.42, owner check 2 item 2: "the completed beads get cleared automatically") ----

const shownIds = (tree) => ids(tree).filter((x) => /^ln\d+$/.test(x)).length;
const rowNames = (data, view, now = 60000) => V.buildBoard(data, { open: [], hidePast: false, ...view }, now).spaces.flatMap((g) => g.sessions).flatMap((b) => b.cards.flatMap((c) => c.rows.map((r) => r.id)));

test('C1 hide done hides the trees done at the press; a row that finishes later stays until the next press', () => {
  const did = {};
  click(drawWith(one(), did), 'show-done');
  const snap = did.patches[0][0].hideDone;
  assert.deepEqual(snap, ['a2']);
  assert.deepEqual(rowNames(one(), { hideDone: snap }), ['a1', 'a3']);
  // a1 and a3 finish after the press: both stay (the old live filter hid a1 at once)
  const later = { sessions: [sess('t1', [
    agentData('a1', { description: 'Lane 1: build it', startedAt: 10000, status: 'done', endedAt: 70000, lastActivityAt: 70000 }),
    lanes[1], agentData('a3', { description: 'Lane 2: check it', startedAt: 30000, status: 'done', endedAt: 71000 }),
  ], { agent: { status: 'working' } })], others: [] };
  assert.deepEqual(rowNames(later, { hideDone: snap }, 80000), ['a1', 'a3']);
  assert.deepEqual(rowNames(later, { hideDone: true }, 80000), [], 'true keeps the plugin meaning: every done tree');
  // the next press: show done (all back), then hide done takes the new snapshot
  const t = drawWith(later, did, { view: { mode: 'list', hideDone: snap, hidePast: false, open: [] } });
  assert.ok(!byId(t, 'show-done').kids[0].includes('✓'), 'unchecked: the done rows of the press are hidden');
  click(t, 'show-done');
  assert.deepEqual(did.patches.at(-1)[0], { hideDone: false });
  assert.deepEqual(V.doneTreeIds(V.buildBoard(later, { hideDone: false, hidePast: false, open: [] }, 80000)).sort(), ['a1', 'a2', 'a3']);
});

test('C2 a done row is still on the board hours after it ended (past the 1 h cache and the plugin 5 min cold time)', () => {
  const data = { sessions: [sess('t1', [agentData('d1', { description: 'Lane 1: done job', startedAt: 1000, status: 'done', endedAt: 2000, lastActivityAt: 2000 })])], others: [] };
  for (const now of [60000, 6 * 60000, 2 * HOUR, 3 * HOUR + 1]) {
    assert.deepEqual(rowNames(data, { hideDone: false }, now), ['d1'], `at ${now} ms`);
    assert.ok(shownIds(draw(data, { now })) > 0);
  }
});

test('C3 the old stored hide done (true) reads as off, so the rows it hid come back; an id list stays', async () => {
  const { hideDoneOf } = await import('./buttons-state.js');
  assert.equal(hideDoneOf(true), false);
  assert.equal(hideDoneOf(undefined), false);
  assert.deepEqual(hideDoneOf(['a2']), ['a2']);
  assert.deepEqual(hideDoneOf([]), []);
});

// ---- box borders end inside the board (ss-3in.42, owner check 2 item 1) ----

// Every text row of the board below the bar: an h_flex whose children all have a fixed width. -> [{ w: sum, runs: [[text, w]] }]
const textRows = (tree) => {
  const inBar = new Set(); walk(byId(tree, 'bar'), (x) => inBar.add(x));
  const wOf = (n) => n.calls.find((c) => c[0] === 'w')?.[1];
  const out = [];
  walk(tree, (n) => {
    if (inBar.has(n) || n.kind !== 'h_flex') return;
    const runs = n.kids.filter((k) => typeof k === 'object' && !k.calls.some((c) => c[0] === 'absolute'));
    if (runs.length && runs.every((k) => typeof wOf(k) === 'number')) out.push({ w: runs.reduce((s, k) => s + wOf(k), 0), runs: runs.map((k) => [k.kids.find((x) => typeof x === 'string') ?? '', wOf(k)]) });
  });
  return out;
};

test('B1 zoom: on_size_change px include the app zoom; the board width in design px is logical / zoom', async () => {
  const { designPx, colsFor: cols, CELL } = await import('./term-style.js');
  assert.equal(designPx(691, 1.2), 691 / 1.2);
  assert.equal(designPx(500, 1), 500);
  assert.equal(designPx(500, 0), 500, 'no zoom known: no change');
  // The owner's board (zoom 1.2, 691 logical px): the old list drew 91 cells, 91 * 7.2246 * 1.2 = 789 px in a 691 px board.
  assert.equal(cols(691 - 10, 10), 91);
  const n = cols(designPx(691, 1.2) - 10, 10);
  assert.ok((n * CELL + 30) * 1.2 <= 691, `${n} cells fit the zoomed board`);
});

test('B2 borders: every list line and diagram row fits the board, narrow and wide, at zoom 1, 1.2 and 2; the box right border meets its corner', async () => {
  const { designPx } = await import('./term-style.js');
  for (const zoom of [1, 1.2, 2]) {
    for (const logical of [480, 691, 1400]) { // 480 at zoom 2 = 29 cells; under ~22 cells the nameW floor of 4 (term-lines.js rowLines, as the plugin) overflows
      const width = designPx(logical, zoom);
      for (const mode of ['list', 'diagram']) {
        for (const motion of [true, false]) {
          const tree = draw(full(), { width, motion, view: { mode, hideDone: false, hidePast: false, open: ['a1'] } });
          const rows = textRows(tree);
          assert.ok(rows.length > 3, `${mode}: rows drawn`);
          // Box lines (list) and every diagram row must end inside the board. A plain footnote is free text, as in the plugin.
          for (const r of rows.filter((x) => mode === 'diagram' || /[│╭╮╰╯]/.test(x.runs.map((y) => y[0]).join('')))) {
            assert.ok((r.w + 2 * 10 + 10) * zoom <= logical + 1e-6, `${mode} ${logical}px zoom ${zoom}: a row of ${r.w} design px runs past the board: ${r.runs.map((x) => x[0]).join("")}`);
            for (const [t, w] of r.runs) assert.ok(Math.abs(w - t.length * 7.2246) < 1e-9 || t === '', `${mode}: run "${t}" is ${w} px, not its cells`);
          }
          // A box is closed when its right border sits in the same column on every row: the run starts are whole cells.
          const ends = (ch) => rows.flatMap((r) => { let x = 0; const o = []; for (const [t, w] of r.runs) { const i = t.lastIndexOf(ch); if (i >= 0) o.push(Math.round((x + i * 7.2246) / 7.2246 * 1e6) / 1e6); x += w; } return o; });
          for (const c of ends(mode === 'list' ? '╮' : '┐')) assert.ok(Number.isInteger(c), `${mode}: a corner at column ${c}`);
        }
      }
    }
  }
});

// ---- the bar (ss-3in.43): one fixed bar at the top; no click, view or label change moves a button ----

const barOf = (tree) => byId(tree, 'bar');
// Each button of the bar in order: [id, width, row index]. Equal lists mean that no button moved.
const places = (tree) => barOf(tree).kids.flatMap((row, ri) => {
  const out = [];
  walk(row, (n) => { const id = n.calls.find((c) => c[0] === 'id')?.[1]; const w = n.calls.find((c) => c[0] === 'w')?.[1]; if (id && typeof w === 'number') out.push([id, w, ri]); });
  return out;
});
const pastData = () => ({ sessions: [sess('t1', [...lanes, agentData('p1', { description: 'Lane 3: old', status: 'done', past: true, startedAt: 5000 })], { agent: { status: 'working' } })], others: [] });

test('4b bar: the first child of the board, outside the scroll area, two rows; at one board width no state moves a button', () => {
  const tree = draw(full());
  assert.equal(tree.kids[0], barOf(tree), 'the bar is the first child: above the summary and the list');
  const scroll = tree.kids.find((k) => k.calls.some((c) => c[0] === 'overflow_y_scrollbar'));
  assert.equal(byId(scroll, 'bar'), undefined, 'the bar does not scroll with the content');
  assert.equal(barOf(tree).kids.length, 2);
  const views = [
    { mode: 'diagram', hideDone: false, hidePast: false, open: [] },
    { mode: 'list', hideDone: true, hidePast: true, open: [] },
    { mode: 'diagram', hideDone: true, hidePast: false, open: ['a1'] },
    { mode: 'list', hideDone: ['a2'], hidePast: false, open: [], scope: 'terminal' },
  ];
  for (const width of [200, 320, 600, 900]) {
    const want = places(draw(full(), { width }));
    assert.deepEqual(want.map((p) => p[0]), ['view-0', 'view-1', 'scope-0', 'scope-1', 'open-board', 'close-board', 'show-done', 'show-past', 'clear-done', 'handoff', 'font']);
    for (const view of views) {
      for (const motion of [true, false]) {
        for (const data of [full(), pastData(), { sessions: [], others: [] }]) {
          for (const fontMenu of [false, true]) {
            assert.deepEqual(places(draw(data, { width, view, motion, fontMenu, fonts: { list: [], error: null } })), want, `moved at ${width}: ${JSON.stringify(view)} motion ${motion} fontMenu ${fontMenu}`);
          }
        }
      }
    }
  }
  for (const row of barOf(draw(full())).kids) assert.ok(!row.calls.some((c) => c[0] === 'flex_wrap'), 'a row never wraps');
});

test('4c bar: Past without past rows stays in place, disabled; the past count shows under the summary; the bar keeps Menlo', () => {
  const tree = draw(full());
  const off = byId(tree, 'show-past');
  assert.equal(off.click, undefined, 'no click without past rows');
  assert.ok(off.calls.some((c) => c[0] === 'opacity' && c[1] === 0.4), 'disabled look');
  const on = byId(draw(pastData()), 'show-past');
  assert.equal(typeof on.click, 'function');
  assert.ok(!on.calls.some((c) => c[0] === 'opacity'));
  assert.ok(texts(draw(pastData())).includes('1 from before /clear'), 'the past count shows under the summary');
  assert.ok(calls(barOf(tree), 'font_family').some((c) => c[0] === 'Menlo'), 'the bar keeps the plugin font');
});

test('7 handoff: the button types /relay now into the session terminal with hc send (register.tsx:835-839)', async () => {
  const press = async (data, focusedTerminal, hcResult) => {
    globalThis.__rec = []; globalThis.__focused = focusedTerminal; globalThis.__hc = hcResult;
    byId(draw(data), 'handoff').click({}, {});
    await new Promise((r) => setTimeout(r, 0));
    const rec = globalThis.__rec;
    globalThis.__focused = undefined; globalThis.__hc = undefined;
    return rec;
  };
  // one session: its terminal, whatever has the focus
  assert.deepEqual(await press(one(), null), [['hc', ['send', 't1', '/relay now']]]);
  // two sessions: the focused one; focus elsewhere: no send, a note says what to do
  const two = { sessions: [sess('t1', lanes), sess('t2', [])], others: [] };
  assert.deepEqual(await press(two, { terminal: 't2' }), [['hc', ['send', 't2', '/relay now']]]);
  const none = await press(two, { terminal: 't9' });
  assert.deepEqual(none.map((x) => x[0]), ['notify']);
  assert.match(none[0][1].body, /^handoff: click the Claude Code terminal/);
  // hc fails (a blocked program, a gone terminal): the error shows as `handoff: <error>`, as in the plugin
  const bad = await press(one(), null, { code: 3, stdout: '', stderr: '{"error":{"hint":"see `hc ls --all`","kind":"not_found","message":"no terminal \\"t1\\""}}\n' });
  assert.deepEqual(bad.map((x) => x[0]), ['hc', 'notify']);
  assert.equal(bad[1][1].body, 'handoff: no terminal "t1"');
});

test('7b flash: a flashing row draws its glyph and right text inverse (color and background swapped) and the glyph bold', () => {
  const data = (flashAt) => ({ sessions: [sess('t1', [agentData('a1', { description: 'Lane 1: build it', status: 'failed', endedAt: 50000, flashAt })], { main: { flashAt } })], others: [] });
  // the board lines only: a filled bar segment also draws dark text on a light fill
  const swapped = (tree) => { const bar = new Set(); walk(byId(tree, 'bar'), (x) => bar.add(x)); let n = 0; walk(tree, (x) => { if (!bar.has(x)) n += x.calls.filter((c) => c[0] === 'text_color' && c[1] === '#141019').length; }); return n; };
  // now 60000: 400 ms after the event, both rows flash: glyph and right text of main and of a1
  const on = draw(data(59600));
  assert.equal(swapped(on), 4);
  assert.ok(calls(on, 'bg').filter((c) => c[0] === '#ff8f9b').length === 2, 'a1 runs take the failed color as background');
  assert.equal(calls(on, 'font_bold').length, 2);
  // 1000 ms after: the flash is over; motion off: never
  for (const tree of [draw(data(59000)), draw(data(59600), { motion: false })]) {
    assert.equal(swapped(tree), 0);
    assert.equal(calls(tree, 'font_bold').length, 0);
  }
});

test('8 buttons: Done, the view segment and the panel motion toggle write the view; Clear done asks every session terminal', () => {
  const did = {};
  const tree = drawWith(one(), did, { fontMenu: true, fonts: { list: [], error: null } });
  const cleared = [];
  click(tree, 'show-done'); click(tree, 'view-1'); click(tree, 'motion');
  assert.deepEqual(did.patches.map((p) => p[0]), [{ hideDone: ['a2'] }, { mode: 'diagram' }, { motion: false }]); // a2: the one done tree
  assert.equal(byId(tree, 'motion').kids[0], '✓ Motion');
  assert.equal(byId(drawWith(one(), did, { motion: false, fontMenu: true, fonts: { list: [], error: null } }), 'motion').kids[0], '  Motion');
  const t2 = drawWith(one(), did, { clearEnded: (t) => cleared.push(t) });
  click(t2, 'clear-done');
  assert.deepEqual(cleared, ['t1']);
});

// ---- clicks: the name of a row opens its detail and focuses the terminal, the rest of the line only focuses ----

test('9 click: the name of a row toggles its detail with its own cx, focuses the session terminal, keeps the overlay open', () => {
  const did = {};
  globalThis.__props = { overlay: 'ov1' };
  const tree = drawWith(one(), did, { overlay: true });
  const i = lineOf(one(), 'Lane 1: build more');
  assert.ok(i >= 0);
  const name = `ln${i}-4`; // the runs of a row: edge, pad, glyph, space, (mark), name
  const r = click(tree, name);
  assert.equal(r.stops, 1);
  assert.deepEqual(did.patches, [[{ open: ['a2'] }, 'function']]);
  assert.deepEqual(did.focused, ['t1']);
  assert.deepEqual(r.rec, [], 'the overlay stays open');
  globalThis.__props = {};
});

test('10 click: a line focuses the terminal; in the overlay it also closes the overlay; no terminal found: it stays open', () => {
  const i = lineOf(one(), 'build it');
  for (const overlay of [false, true]) {
    globalThis.__props = overlay ? { overlay: 'ov1' } : {};
    const did = {};
    const r = click(drawWith(one(), did, { overlay }), `ln${i}`);
    assert.deepEqual(did.focused, ['t1']);
    assert.deepEqual(did.patches ?? [], []);
    assert.equal(r.stops, 1);
    assert.deepEqual(r.rec, overlay ? [['closeOverlay', 'ov1']] : []);
  }
  globalThis.__props = { overlay: 'ov1' };
  const r = click(drawWith(one(), {}, { overlay: true, focus: () => { throw new Error('no such terminal'); } }), `ln${i}`);
  assert.deepEqual(r.rec, []);
  globalThis.__props = {};
});

test('11 detail: an open row draws its lines under it, a closed one none; every clickable element has a unique id', () => {
  const open = draw(one(), { view: { mode: 'list', hideDone: false, hidePast: false, open: ['a2', 'main:t1'] } });
  const all = texts(open);
  assert.equal(all.filter((x) => x.includes('tokens')).length, 2, 'main and a2 only');
  assert.ok(!texts(draw(one())).some((x) => x.includes('tokens')));
  const clickable = []; walk(open, (x) => { if (x.click) clickable.push(x.calls.find((c) => c[0] === 'id')?.[1]); });
  assert.ok(clickable.length > 10 && clickable.every(Boolean));
  assert.equal(new Set(clickable).size, clickable.length);
});

test('12 other agents: a Herdr agent that is not Claude Code is one text line that focuses its terminal', () => {
  const did = {};
  const data = { sessions: [], others: [{ ...herdr('t3', { app: 'codex', status: 'working' }), seenAt: 1000 }] };
  const tree = drawWith(data, did);
  assert.ok(texts(tree).some((x) => x.includes('codex')));
  const i = lineOf(data, 'codex');
  click(tree, `ln${i}`);
  assert.deepEqual(did.focused, ['t3']);
});
