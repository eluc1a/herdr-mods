// The render test of ss-3in.42: the text lines of the list view equal the lines the /board plugin draws for the same input.
// golden.json is the output of the plugin's own ui.render handler (register.tsx:446), written by fixtures/plugin-render/harness.js
// (bun, reads ~/.claude/plugins/cache/claude-mods/agent-board/0.3.1). The test below needs no plugin and no bun.
// The only allowed difference: the plugin's footer key hints (two lines) are bordered buttons here, so they are not text lines.
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildBoard } from './view.js';
import { boardLines, lineText, flashLeft, FLASH_MS } from './term-lines.js';
import { PALETTE, termColor } from './term-style.js';
import { NOW, scenarios, raw } from './fixtures/plugin-render/fixture.js';

const golden = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/plugin-render/golden.json', import.meta.url)), 'utf8'));
const KEY_LINES = 2; // `hide done  clear done  diagram` and `motion off  handoff  esc close`
const mine = (sc) => {
  // the plugin names the main row `main`, the mod `main:<terminal>`
  const view = { ...sc.view, open: sc.view.open.map((id) => (id === 'main' ? 'main:t1' : id)) };
  const m = buildBoard(raw(), view, NOW + sc.shift);
  return boardLines(m, { cols: sc.cols, now: NOW + sc.shift, motion: !sc.view.still });
};

for (const sc of scenarios) {
  test(`list lines equal the plugin lines: ${sc.name}`, () => {
    const { head, body, foot } = mine(sc);
    const want = golden[sc.name].slice(0, -KEY_LINES);
    assert.deepEqual([...head, ...body, ...foot].map(lineText), want.map((l) => l.text));
    // Every line is exactly the pane width, or shorter only where the plugin is (the summary, a heading, a note).
    for (const l of body) assert.ok(lineText(l).length <= sc.cols, lineText(l));
  });

  test(`row flash: the same runs are inverse and bold as in the plugin (register.tsx:590-611): ${sc.name}`, () => {
    const { head, body, foot } = mine(sc);
    const want = golden[sc.name].slice(0, -KEY_LINES);
    const flags = (runs, t, inv) => runs.filter((r) => r[t].trim() !== '').map((r) => `${r[t]}${r[inv] ? ' inverse' : ''}${r.bold ? ' bold' : ''}`);
    [...head, ...body, ...foot].forEach((l, i) => {
      if (!want[i].runs.some((r) => r.inverse || r.bold) && !l.runs.some((r) => r.inv || r.bold)) return;
      assert.deepEqual(flags(l.runs, 't', 'inv'), flags(want[i].runs, 'text', 'inverse'), `line ${i}: ${lineText(l)}`);
    });
  });

  test(`list colors equal the plugin colors, run by run: ${sc.name}`, () => {
    const { head, body, foot } = mine(sc);
    const want = golden[sc.name].slice(0, -KEY_LINES);
    const colors = (runs) => runs.filter((r) => r.t.length > 0).map((r) => [r.t.trim() === '' ? null : r.t, r.c]);
    const plug = (runs) => runs.filter((r) => r.text.length > 0).map((r) => [r.text.trim() === '' ? null : r.text, r.color]);
    [...head, ...body, ...foot].forEach((l, i) => {
      // A run of spaces has no visible color: compare only the runs that show something.
      const a = colors(l.runs).filter((x) => x[0] !== null);
      const b = plug(want[i].runs).filter((x) => x[0] !== null);
      assert.deepEqual(a.map((x) => x[1]), b.map((x) => x[1]).map((c) => (c === null ? PALETTE.text : c)), `line ${i}: ${lineText(l)}`);
    });
  });
}

test('row flash: the fixture flashes main, a failed row and a working row, not a row at exactly FLASH_MS, and none while still', () => {
  const inverse = (name) => golden[name].filter((l) => l.runs.some((r) => r.inverse)).map((l) => l.text.trim().split(/\s+/).slice(0, 3).join(' '));
  assert.equal(FLASH_MS, 1000);
  assert.deepEqual(inverse('wide'), ['○ main opus', '│ ✗ fix', '│ ├ ⠋']);
  assert.deepEqual([inverse('hide-done-still'), inverse('quiet-cleared')], [[], []]);
});

test('flashLeft: ms until the first flash ends (the board redraws then); none when no row flashes', () => {
  const m = buildBoard(raw(), { open: [] }, NOW);
  assert.equal(flashLeft(m, NOW), 1); // main flashed at NOW - 999
  assert.equal(flashLeft(m, NOW + 1), 699); // a4 at NOW - 300
  assert.equal(flashLeft(m, NOW + 900), null);
});

test('the plugin lines came from the plugin: the golden file holds the plugin key hint lines', () => {
  for (const sc of scenarios) {
    const last = golden[sc.name].slice(-KEY_LINES).map((l) => l.text);
    assert.match(last[0], /^(hide|show) done {2}clear done {2}(diagram|list)/);
    assert.match(last[1], /^motion (on|off) {2}handoff {2}esc close/);
  }
});

test('lane colors: lane 1 to 5 in turn, then again (register.tsx:41)', () => {
  assert.deepEqual(['#c08cff', '#5ce1e6', '#ff79e0', '#6aa6ff', 'foreground'].map(termColor), ['#c08cff', '#5ce1e6', '#ff79e0', '#6aa6ff', '#f2f2f2']);
});
