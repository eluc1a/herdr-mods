// The pure model of the button bar (ss-3in.48): two fixed rows that never wrap. No Herdr imports, so node tests load it.
//   row 1: [List | Diagram] [This terminal | All terminals] ............ [open] [close]
//   row 2: Show: [✓ Done] [✓ Past]   [Clear done] [Handoff] ............ [Aa]
// A button never moves: its width depends on its tier and its own labels, never on the state. Only the tier changes, and only
// with the board width: the first tier whose two rows fit is used, down to single letters at the narrowest board.
import { CELL, PALETTE as C } from "./term-style.js";
import { doneTreeIds } from "./view.js";

export const BTN_GAP = 4; // px between buttons of a group
export const BTN_H = 20; // px of every button (LINE_H + 6)
export const PAD = 10; // px left and right of the board text (list-view.js PAD)
export const MIN_BOARD = 175; // the smallest board width in design px: colsFor floors at 20 cells (term-style.js colsFor)
// The room of the bar for a board width in design px.
export const barWidth = (board) => board - 2 * PAD;
// px of a button: the label in cells, 5 px padding and the 1 px border each side.
export const bw = (label, cell = CELL) => Math.ceil(label.length * cell) + 12;

// The labels of each tier. tog: what a checked toggle puts before its label. show: the "Show:" text in front of the filters.
const TIERS = [
  { name: "full", gg: 12, show: "Show:", tog: "✓ ", view: ["List", "Diagram"], scope: ["This terminal", "All terminals"], done: "Done", past: "Past", clear: "Clear done", handoff: "Handoff", open: "open", close: "close", motion: "Motion" },
  { name: "short", gg: 12, show: "", tog: "✓ ", view: ["List", "Diagram"], scope: ["This", "All"], done: "Done", past: "Past", clear: "Clear", handoff: "Handoff", open: "open", close: "close", motion: "Motion" },
  { name: "compact", gg: 8, show: "", tog: "✓", view: ["List", "Diag"], scope: ["1", "All"], done: "Done", past: "Past", clear: "Clr", handoff: "Hnd", open: "+", close: "x", motion: "Motion" },
  { name: "tiny", gg: 5, show: "", tog: "✓", view: ["L", "D"], scope: ["1", "All"], done: "D", past: "P", clear: "C", handoff: "H", open: "+", close: "x", motion: "Motion" },
];

const btn = (id, label, press, extra = {}) => ({ kind: "btn", id, label, w: bw(label), press, ...extra });
// A segmented control: two halves, the chosen one filled. The chosen half has no press: a click on it does nothing.
const seg = (id, labels, at, patches) => ({
  type: "seg",
  items: labels.map((l, i) => btn(`${id}-${i}`, l, i === at ? null : { patch: patches[i] }, { selected: i === at, side: i ? "r" : "l" })),
});
// A check toggle: checked = the rows show (or the option is on); the label keeps its width in both states.
const toggle = (id, t, name, checked, press, extra = {}) => btn(id, (checked ? t.tog : " ".repeat(t.tog.length)) + name, press,
  { checked, w: bw(t.tog + name), ...extra });

export const motionToggle = (motion) => toggle("motion", TIERS[0], TIERS[0].motion, motion, { patch: { motion: !motion } });

const groupW = (g, gap = BTN_GAP) => g.items.reduce((s, b) => s + b.w, 0) + (g.type === "seg" ? 0 : gap * (g.items.length - 1));
// A row = left groups (a gap of gg between them), then the free space (a gap of gg on each side), then the right group.
export const rowWidth = (row, gg) => row.left.reduce((s, g, i) => s + groupW(g) + (i ? gg : 0), 0) + (row.right ? 2 * gg + groupW(row.right) : 0);

function build(t, s) {
  const v = s.view;
  const diagram = v.mode === "diagram";
  const text = t.show ? [{ kind: "text", label: t.show, w: bw(t.show) - 12 }] : [];
  return {
    tier: t.name, gg: t.gg,
    rows: [
      { id: "row-see",
        left: [
          seg("view", t.view, diagram ? 1 : 0, [{ mode: "list" }, { mode: "diagram" }]),
          seg("scope", t.scope, v.scope === "terminal" ? 0 : 1, [{ scope: "terminal" }, { scope: "all" }])],
        right: { type: "set", items: [
          ...(s.overlay ? [] : [btn("open-board", t.open, { action: "openBoard" })]),
          btn("close-board", t.close, { action: "closeBoard" })] } },
      { id: "row-act",
        left: [
          { type: "set", items: [...text,
            toggle("show-done", t, t.done, !v.hideDone, { patch: { hideDone: v.hideDone ? false : doneTreeIds(s.board) } }),
            toggle("show-past", t, t.past, !v.hidePast, { patch: { hidePast: !v.hidePast } }, { disabled: !s.past })] },
          { type: "set", items: [
            btn("clear-done", t.clear, { action: "clearDone" }, { danger: true }),
            btn("handoff", t.handoff, { action: "handoff" })] }],
        right: { type: "set", items: [btn("font", "Aa", { action: "toggleFonts" }, { selected: s.fontMenu === true })] } },
    ],
  };
}

// state = { view: { mode, scope, hideDone, hidePast }, board (the built board, for the done ids at a press), past: bool
// (pastVisible), overlay, fontMenu, width: the room of the bar in px (barWidth) }.
export function barModel(state) {
  let m;
  for (const t of TIERS) {
    m = build(t, state);
    if (m.rows.every((r) => rowWidth(r, t.gg) <= state.width)) break;
  }
  return m;
}

// The colors of a button at rest. A fill or a border always: segments and toggles are filled when chosen, else bordered.
export const look = (b) => {
  const on = b.selected || b.checked;
  return { border: b.danger ? C.failed : C.muted, fill: on ? C.muted : null, text: on ? C.bg : C.text, opacity: b.disabled ? 0.4 : 1 };
};
