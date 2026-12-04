import test from 'node:test';
import assert from 'node:assert';
import { barModel, barWidth, rowWidth, motionToggle, look, MIN_BOARD, BTN_GAP } from './bar-model.js';
import { PALETTE as C } from './term-style.js';

const board = { spaces: [{ sessions: [{ cards: [{ rows: [{ id: 'a', kind: 'done', depth: 0 }, { id: 'b', kind: 'working', depth: 0 }] }] }] }] };
const st = (view = {}, o = {}) => ({ view: { mode: 'list', scope: 'all', hideDone: false, hidePast: false, ...view }, board, past: true, overlay: false, fontMenu: false, width: 1000, ...o });
const items = (m) => m.rows.flatMap((r) => [...r.left, r.right]).flatMap((g) => g.items);
const by = (m, id) => items(m).find((b) => b.id === id);
const labels = (m, ids) => ids.map((id) => by(m, id).label);

test('full tier: labels and ids, two rows', () => {
  const m = barModel(st());
  assert.equal(m.tier, 'full');
  assert.deepEqual(m.rows.map((r) => r.id), ['row-see', 'row-act']);
  assert.deepEqual(items(m).map((b) => b.label.trim()), ['List', 'Diagram', 'This terminal', 'All terminals', 'open', 'close', 'Show:', '✓ Done', '✓ Past', 'Clear done', 'Handoff', 'Aa']);
});

test('segments: the chosen half is selected and has no press; the other half presses', () => {
  for (const [view, sel] of [[{ mode: 'list' }, 'view-0'], [{ mode: 'diagram' }, 'view-1']]) {
    const m = barModel(st(view));
    assert.equal(items(m).filter((b) => b.selected && b.id.startsWith('view')).map((b) => b.id)[0], sel);
    assert.equal(by(m, sel).press, null);
  }
  assert.deepEqual(by(barModel(st({ mode: 'list' })), 'view-1').press, { patch: { mode: 'diagram' } });
  assert.deepEqual(by(barModel(st({ mode: 'diagram' })), 'view-0').press, { patch: { mode: 'list' } });
  assert.equal(by(barModel(st({ scope: 'terminal' })), 'scope-0').selected, true);
  assert.equal(by(barModel(st({ scope: 'terminal' })), 'scope-0').press, null);
  assert.deepEqual(by(barModel(st({ scope: 'terminal' })), 'scope-1').press, { patch: { scope: 'all' } });
  assert.deepEqual(by(barModel(st({ scope: 'all' })), 'scope-0').press, { patch: { scope: 'terminal' } });
});

test('toggles: checked shows the check mark, hidden does not; the press keeps the old behavior', () => {
  const on = barModel(st());
  assert.equal(by(on, 'show-done').checked, true);
  assert.equal(by(on, 'show-done').label, '✓ Done');
  assert.deepEqual(by(on, 'show-done').press, { patch: { hideDone: ['a'] } }); // only the rows done at the press
  const off = barModel(st({ hideDone: ['a'], hidePast: true }));
  assert.equal(by(off, 'show-done').checked, false);
  assert.ok(!by(off, 'show-done').label.includes('✓'));
  assert.deepEqual(by(off, 'show-done').press, { patch: { hideDone: false } });
  assert.deepEqual(by(off, 'show-past').press, { patch: { hidePast: false } });
  assert.deepEqual(by(on, 'show-past').press, { patch: { hidePast: true } });
});

test('Past is disabled in place when no past rows exist', () => {
  const m = barModel(st({}, { past: false }));
  assert.equal(by(m, 'show-past').disabled, true);
  assert.equal(look(by(m, 'show-past')).opacity, 0.4);
  assert.equal(by(barModel(st()), 'show-past').disabled, false);
});

test('actions: Clear done has a red border, Handoff and Aa call their handlers', () => {
  const m = barModel(st());
  assert.equal(look(by(m, 'clear-done')).border, C.failed);
  assert.equal(look(by(m, 'handoff')).border, C.muted);
  assert.deepEqual(by(m, 'clear-done').press, { action: 'clearDone' });
  assert.deepEqual(by(m, 'handoff').press, { action: 'handoff' });
  assert.deepEqual(by(m, 'font').press, { action: 'toggleFonts' });
  assert.equal(by(m, 'font').label, 'Aa');
  assert.equal(by(barModel(st({}, { fontMenu: true })), 'font').selected, true);
});

test('open exists only in the docked copy; close always', () => {
  assert.ok(by(barModel(st()), 'open-board'));
  assert.equal(by(barModel(st({}, { overlay: true })), 'open-board'), undefined);
  assert.deepEqual(by(barModel(st({}, { overlay: true })), 'close-board').press, { action: 'closeBoard' });
});

test('every button has a fill or a border at rest', () => {
  for (const o of [{}, { past: false }, { hideDone: ['a'] }])
    for (const b of items(barModel(st(o)))) if (b.kind === 'btn') { const k = look(b); assert.ok(k.border || k.fill, b.id); }
});

test('motion toggle', () => {
  assert.equal(motionToggle(true).label, '✓ Motion');
  assert.ok(!motionToggle(false).label.includes('✓'));
  assert.equal(motionToggle(true).w, motionToggle(false).w);
  assert.deepEqual(motionToggle(true).press, { patch: { motion: false } });
  assert.deepEqual(motionToggle(false).press, { patch: { motion: true } });
});

// Fixed widths: a state change never changes a width or the tier.
test('widths do not change with the state', () => {
  const combos = [];
  for (const mode of ['list', 'diagram']) for (const scope of ['all', 'terminal']) for (const hideDone of [false, ['a']])
    for (const hidePast of [false, true]) for (const past of [true, false]) for (const fontMenu of [false, true])
      combos.push(st({ mode, scope, hideDone, hidePast }, { past, fontMenu }));
  for (const width of [1000, 400, 300, 230, barWidth(MIN_BOARD)]) {
    const ref = barModel({ ...combos[0], width });
    const sig = (m) => `${m.tier} ${items(m).map((b) => `${b.id}:${b.w}`).join(' ')}`;
    for (const c of combos) assert.equal(sig(barModel({ ...c, width })), sig(ref), `width ${width}`);
  }
});

test('tier by width: full labels, then short, compact and tiny; two rows always fit', () => {
  const seen = new Set();
  for (let width = barWidth(MIN_BOARD); width <= 700; width++) {
    for (const overlay of [false, true]) {
      const m = barModel(st({}, { width, overlay }));
      seen.add(m.tier);
      for (const r of m.rows) assert.ok(rowWidth(r, m.gg) <= width, `${m.tier} ${r.id} ${rowWidth(r, m.gg)} > ${width}`);
    }
  }
  assert.deepEqual([...seen].sort(), ['compact', 'full', 'short', 'tiny']);
});

test('minimum board: tiny labels, nothing wraps, group gap is wider than the button gap', () => {
  const m = barModel(st({}, { width: barWidth(MIN_BOARD) }));
  assert.equal(m.tier, 'tiny');
  assert.deepEqual(labels(m, ['view-0', 'view-1', 'scope-0', 'scope-1', 'clear-done', 'handoff']), ['L', 'D', '1', 'All', 'C', 'H']);
  assert.ok(m.gg > BTN_GAP);
  assert.equal(barModel(st({}, { width: 380 })).tier, 'short');
  assert.deepEqual(labels(barModel(st({}, { width: 380 })), ['scope-0', 'scope-1']), ['This', 'All']);
  assert.deepEqual(labels(barModel(st()), ['scope-0', 'scope-1']), ['This terminal', 'All terminals']);
});
