// Pure port of the /board diagram (hooks/diagram.ts of plugin agent-board 0.3.1). Bead ss-3in.27. No Herdr imports.
// Node = { label, glyph, color, meta, isLive, kids, title?, edge? }. Colors are opaque keys: the caller maps them.
// diagram(root, width, frame, line, pulse) -> { rows: [[{ text, color }]], isCut }, width in cells.
//   frame undefined: every live cell lit, still. A number: the lit cells move one cell a frame, repeating every PULSE cells.
//   frame null (added here): no cell lit, the base of a layered animation.

export const BOX_MAX = 24;
export const BOX_MIN = 12;
const BOX_H = 5; // a box: its borders around three lines, the name in up to two and the meta under it
const MID = Math.floor(BOX_H / 2); // the row of a box where its lines join
const GAP = 1; // rows between sibling boxes
const LINK = 3; // columns between a box and its children: the stub, the bus and the lead
export const PULSE = 4; // one lit cell in every PULSE cells of a live line
// A line cell's arms as bits: up 8, down 4, left 2, right 1.
const JOIN = { 12: '│', 3: '─', 5: '┌', 6: '┐', 9: '└', 10: '┘', 7: '┬', 11: '┴', 13: '├', 14: '┤', 15: '┼' };
const HEAVY = { '─': '━', '│': '┃' };

export const fit = (v, w) => (v.length <= w ? v : `${v.slice(0, Math.max(0, w - 1))}…`);

// The label in one line of w, else two, broken at the last space that fits; the rest is cut.
function lines(label, w) {
  if (label.length <= w) return [label];
  const at = label.lastIndexOf(' ', w);
  return at > 0 ? [label.slice(0, at), fit(label.slice(at + 1), w)] : [label.slice(0, w), fit(label.slice(w), w)];
}

// The rows over n's box: the headings over its first child, its first grandchild and so on, so n sits level with them.
const lift = (n) => (n.kids[0] === undefined ? 0 : (n.kids[0].title === undefined ? 0 : 1) + lift(n.kids[0]));
const slot = (k) => (k.title === undefined ? 0 : 1) + span(k); // a child's rows: its heading, then its subtree
const span = (n) => (n.kids.length === 0 ? BOX_H : n.kids.reduce((s, k) => s + slot(k) + GAP, -GAP));
const depth = (n) => (n.kids.length === 0 ? 0 : 1 + Math.max(...n.kids.map(depth)));
const isLive = (n) => n.isLive || n.kids.some(isLive);

export function diagram(root, width, frame, line, pulse) {
  // The widest boxes that fit; at the narrowest, the rows cut at the pane's edge.
  const d = depth(root);
  const bw = Math.max(BOX_MIN, Math.min(BOX_MAX, Math.floor((width - d * LINK) / (d + 1))));
  const gridW = (d + 1) * bw + d * LINK;
  const grid = Array.from({ length: span(root) }, () => Array.from({ length: gridW }, () => ({ ch: ' ', color: line })));
  const put = (x, y, cell) => { grid[y][x] = cell; };
  const write = (x, y, s, color) => [...s].forEach((ch, i) => put(x + i, y, { ch, color }));

  // Draws n's subtree from row y0, its box at row y, level with its first child's. `base` is the distance of the joint
  // on n's right border, so one pulse flows on from main through each box to its children.
  const place = (n, x, y0, base) => {
    const y = y0 + lift(n);
    const [first = '', second] = lines(n.label, bw - 6);
    const body = [[` ${n.glyph} ${first}`, n.color]];
    if (second !== undefined) body.push([`   ${second}`, n.color]);
    body.push([`   ${fit(n.meta, bw - 6)}`, line]);
    const edge = n.edge ?? line;
    write(x, y, `╭${'─'.repeat(bw - 2)}╮`, edge);
    for (let i = 0; i < BOX_H - 2; i += 1) {
      const [text, color] = body[i] ?? ['', line];
      write(x, y + 1 + i, '│', edge);
      write(x + 1, y + 1 + i, text.padEnd(bw - 2), color);
      write(x + bw - 1, y + 1 + i, '│', edge);
    }
    write(x, y + BOX_H - 1, `╰${'─'.repeat(bw - 2)}╯`, edge);
    if (n.kids.length === 0) return;

    const r = x + bw - 1;
    const my = y + MID;
    let ky = y0;
    const ends = n.kids.map((k) => {
      if (k.title !== undefined) {
        write(r + LINK + 1, ky, fit(k.title, gridW - r - LINK - 1), k.edge ?? line);
        ky += 1;
      }
      const at = ky + lift(k) + MID;
      place(k, r + LINK + 1, ky, base + LINK + bw + (at - my));
      ky += span(k) + GAP;
      return { at, isLive: isLive(k) };
    });
    const anyLive = ends.some((e) => e.isLive);
    put(r, my, { ch: '├', color: line, d: base, isLive: anyLive });
    put(r + 1, my, { ch: '─', color: line, d: base + 1, isLive: anyLive });
    const hi = Math.max(...ends.map((e) => e.at));
    for (let yy = my; yy <= hi; yy += 1) {
      const arms = (yy > my ? 8 : 0) | (yy < hi ? 4 : 0) | (yy === my ? 2 : 0) | (ends.some((e) => e.at === yy) ? 1 : 0);
      const live = ends.some((e) => e.isLive && e.at >= yy); // a bus cell leads to each child at or under it
      put(r + 2, yy, { ch: JOIN[arms] ?? '│', color: line, d: base + 2 + (yy - my), isLive: live });
    }
    for (const e of ends) {
      put(r + 3, e.at, { ch: '─', color: line, d: base + 3 + (e.at - my), isLive: e.isLive });
      put(r + 4, e.at, { ch: '┤', color: line, d: base + 4 + (e.at - my), isLive: e.isLive });
    }
  };
  place(root, 0, 0, -1); // main's stub is distance 0

  const isLit = (c) => c.isLive === true && c.d !== undefined && frame !== null
    && (frame === undefined || (((c.d - frame) % PULSE) + PULSE) % PULSE === 0);
  const isCut = gridW > width;
  const pad = isCut ? 0 : Math.floor((width - gridW) / 2);
  const rows = grid.map((row) => {
    const cells = isCut && row.slice(width - 1).some((c) => c.ch !== ' ') ? [...row.slice(0, width - 1), { ch: '…', color: line }] : row.slice(0, width);
    const runs = pad > 0 ? [{ text: ' '.repeat(pad), color: line }] : [];
    for (const cell of cells) {
      const lit = isLit(cell);
      const ch = lit ? (HEAVY[cell.ch] ?? cell.ch) : cell.ch;
      const color = lit ? pulse : cell.color;
      const last = runs[runs.length - 1];
      if (last?.color === color) last.text += ch;
      else runs.push({ text: ch, color });
    }
    return runs;
  });
  return { rows, isCut };
}

// The layers of an animated diagram, so no cell is drawn twice (bead ss-3in.43). A cell is live when some frame differs from
// the unlit base there. Per row: `base` holds every non-live cell (live cells become spaces), `unlit[f]` the live cells that
// are not lit in frame f (the lines' color), `lit[f]` the lit cells of frame f (the pulse color). Each cell shows a glyph in
// exactly one layer; the others hold a space there. Layers are full-width strings, so they line up from column 0.
export function layers(root, width, line, pulse) {
  const b = diagram(root, width, null, line, pulse);
  const fr = Array.from({ length: PULSE }, (_, f) => diagram(root, width, f, line, pulse).rows);
  const cells = (runs) => runs.flatMap((r) => [...r.text].map((ch) => ({ ch, color: r.color })));
  const same = (a, c) => a.ch === c.ch && a.color === c.color;
  const rows = b.rows.map((runs, y) => {
    const base = cells(runs);
    const per = fr.map((f) => cells(f[y]));
    const live = base.map((c, x) => per.some((p) => !same(p[x], c)));
    const out = [];
    base.forEach((c, x) => {
      const cell = live[x] ? { ch: ' ', color: line } : c;
      const last = out[out.length - 1];
      if (last?.color === cell.color) last.text += cell.ch;
      else out.push({ text: cell.ch, color: cell.color });
    });
    return {
      base: out,
      hasLive: live.some(Boolean),
      unlit: per.map((p) => base.map((c, x) => (live[x] && same(p[x], c) ? c.ch : ' ')).join('')),
      lit: per.map((p) => base.map((c, x) => (live[x] && !same(p[x], c) ? p[x].ch : ' ')).join('')),
    };
  });
  return { rows, isCut: b.isCut };
}
