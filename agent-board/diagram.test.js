// Port of the diagram tests of /board (tests/board.test.ts 816-910) plus the frame and join tests of bead ss-3in.27.
import test from 'node:test';
import assert from 'node:assert/strict';
import { diagram } from './diagram.js';

const leaf = (label, isLive) => ({ label, glyph: '·', color: '#e6e1f2', meta: 'haiku · 0:12', isLive, kids: [] });
const tree = (...kids) => ({ label: 'main', glyph: '○', color: '#e6e1f2', meta: 'opus · 1:00', isLive: false, kids });
const row = (rows, y) => (rows[y] ?? []).map((r) => r.text).join('');
// The lit cells of a diagram, as "row:column".
const lit = (rows) => rows.flatMap((runs, y) =>
  runs.flatMap((r) => [...r.text].map(() => r.color)).flatMap((color, x) => (color === 'pulse' ? [`${y}:${x}`] : [])));
const D = (root, w, f) => diagram(root, w, f, 'line', 'pulse');

test('a lane heading sits over its first box, and the parent stays level with that box', () => {
  const rows = D(tree({ ...leaf('implement', false), title: 'Lane 1 · feat-x' }, leaf('review', false), { ...leaf('write', false), title: 'Lane 2' }), 44, 0).rows;
  assert.equal(rows.length, 1 + 5 + 1 + 5 + 1 + 1 + 5);
  assert.equal(row(rows, 0).trim(), 'Lane 1 · feat-x');
  assert.match(row(rows, 1), /^╭─+╮   ╭─+╮$/);
  assert.ok(row(rows, 3).includes('├─┬─┤'));
  assert.ok(row(rows, 9).includes('├─┤'));
  assert.equal(row(rows, 13).trimEnd(), `${' '.repeat(21)}│ Lane 2`);
  assert.ok(row(rows, 16).includes('└─┤'));
});

test("a lane's box and heading take its color; main's box keeps the lines' color", () => {
  const rows = D(tree({ ...leaf('implement', false), title: 'Lane 1', edge: 'violet' }), 44, 0).rows;
  assert.equal(rows[0].find((r) => r.text.includes('Lane 1')).color, 'violet');
  assert.deepEqual(rows[1].map((r) => r.color), ['line', 'violet']);
});

test('a wide tree grows down; a deep tree narrows its boxes to fit the pane, then cuts at its edge', () => {
  const kids = (n) => Array.from({ length: n }, (_, i) => leaf(`agent ${i}`, false));
  const chain = (n) => (n === 0 ? leaf('end', false) : { ...leaf(`level ${n}`, false), kids: [chain(n - 1)] });
  const width = (rows) => Math.max(...rows.map((r) => r.map((x) => x.text).join('').length));
  const wide = D(tree(...kids(8)), 44, 0);
  assert.equal(wide.isCut, false);
  assert.equal(wide.rows.length, 8 * 5 + 7);
  const fits = D(tree(chain(1)), 44, 0);
  assert.equal(fits.isCut, false);
  assert.ok(width(fits.rows) <= 44);
  const cut = D(tree(chain(2)), 44, 0);
  assert.equal(cut.isCut, true);
  assert.equal(width(cut.rows), 44);
  assert.ok(cut.rows.some((r) => r.map((x) => x.text).join('').endsWith('…')));
});

test('frame undefined holds every live cell lit with heavy glyphs; frame null lights none', () => {
  const root = tree(leaf('a', true));
  const still = D(root, 44, undefined).rows;
  assert.ok(lit(still).length > 0);
  assert.ok(still.map((r) => r.map((x) => x.text).join('')).join('').match(/[━┃]/));
  assert.deepEqual(lit(D(root, 44, null).rows), []);
});

test('a frame number moves the lit cells by one cell per frame and they repeat every 4 cells', () => {
  const root = tree(leaf('a', true));
  const col = (f) => lit(D(root, 44, f).rows).map((s) => Number(s.split(':')[1]));
  const f0 = col(0);
  const f1 = col(1);
  assert.ok(f0.length > 0);
  // The stub row of main runs to the right: the lit columns of frame 1 sit one cell to the right of frame 0 on that row.
  const mid = (f) => lit(D(root, 44, f).rows).filter((s) => s.startsWith('2:')).map((s) => Number(s.split(':')[1]));
  assert.deepEqual(mid(1).map((c) => c - 1), mid(0).filter((c) => mid(1).includes(c + 1)));
  assert.notDeepEqual(f0, f1);
  assert.deepEqual(col(4), f0);
  assert.deepEqual(lit(D(root, 44, 0).rows), lit(D(root, 44, 4).rows));
});

test('joins ├ ┤ ┬ └ draw where lines meet', () => {
  const rows = D(tree(leaf('a', false), leaf('b', false), leaf('c', false)), 44, undefined).rows.map((r) => r.map((x) => x.text).join(''));
  const all = rows.join('\n');
  for (const ch of ['├', '┤', '┬', '└']) assert.ok(all.includes(ch), ch);
  assert.ok(rows.some((r) => r.includes('├─┬─┤'))); // main's stub, the bus top, the lead into the middle child
  // shortcut: ┴ and ┼ are in the join table of /board but no tree reaches them (a bus has its left arm only on its top row).
});

test('a tree with no live agent has no lit cell', () => {
  assert.deepEqual(lit(D(tree(leaf('a', false), leaf('b', false)), 44, 0).rows), []);
  assert.deepEqual(lit(D(tree(), 44, 0).rows), []);
});

// Bead ss-3in.43. diagram.golden.json holds the output of the plugin's own hooks/diagram.ts (agent-board 0.3.1, run in node)
// for the fixture below: the diagram text lines per width and frame. Our port must give the same lines.
import { readFileSync } from 'node:fs';
import { layers } from './diagram.js';

const golden = JSON.parse(readFileSync(new URL('./diagram.golden.json', import.meta.url), 'utf8'));
const fx = () => {
  const l = (label, isLive, extra = {}) => ({ label, glyph: '●', color: '#e6e1f2', meta: 'opus · 0:12', isLive, kids: [], ...extra });
  return { label: 'main', glyph: '○', color: '#e6e1f2', meta: 'opus · 1:00', isLive: false, kids: [
    l('implement the thing', true, { title: 'Lane 1 · feat-x', edge: '#b48ef0', kids: [l('write tests', true, { color: '#ffb055' }), l('review', false)] }),
    l('docs', false, { title: 'Lane 2', edge: '#b48ef0' })] };
};

test('diagram text lines equal the plugin diagram output for the same fixture', () => {
  for (const [key, want] of Object.entries(golden)) {
    const [w, f] = key.split('/');
    const d = diagram(fx(), Number(w), f === 'undefined' ? undefined : Number(f), '#9d97b8', '#ffb055');
    assert.deepEqual(d.rows.map((r) => r.map((x) => x.text).join('')), want.lines, key);
    assert.deepEqual(d.rows, want.runs, key); // text and color of every run, as the plugin's diagram.ts gives them
    assert.equal(d.isCut, want.isCut, key);
  }
});

test('layers: each cell has a glyph in exactly one layer, and the layers add up to the plugin frame', () => {
  for (const w of [60, 34]) {
    const L = layers(fx(), w, '#9d97b8', '#ffb055');
    L.rows.forEach((r, y) => {
      const base = r.base.map((x) => x.text).join('');
      for (let f = 0; f < 4; f += 1) {
        const parts = [base, r.unlit[f], r.lit[f]].map((s) => [...s]);
        const out = parts[0].map((_, x) => {
          const g = parts.map((p) => p[x]).filter((c) => c !== ' ');
          assert.ok(g.length <= 1, `doubled glyph at ${w}/${f} ${y}:${x}`);
          return g[0] ?? ' ';
        });
        assert.equal(out.join(''), golden[`${w}/${f}`].lines[y], `${w}/${f} row ${y}`);
      }
    });
    assert.ok(L.rows.some((r) => r.hasLive));
    // the pulse-colored box text is not live: it stays in the base
    assert.ok(L.rows.some((r) => r.base.some((x) => x.color === '#ffb055')));
  }
});
