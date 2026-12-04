// The list view of the Herdr agent board. A copy of the /board plugin pane (bead ss-3in.42): monospace text cells, the same lines
// in the same order. term-lines.js builds the lines (pure, tested against the plugin's own render). This file turns them into elements.
// renderBoard(model, ctx) returns the whole panel body: the buttons, the summary line, then the list lines (or the diagram), the notes.
// ctx = { t: theme(), now, view, setView(patch), motion, overlay, width, focus(terminal), openBoard(), clearEnded(terminal),
//   font?: { family, cell, line, size } (term-style.js sizedFont, default the plugin's Menlo 12), fontMenu?, fonts?, toggleFonts(),
//   setFont(f), setFontSize(size) }.
// Only the buttons are not in the plugin: its key hints are bordered buttons here (owner: "don't include hot keys.").
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { PALETTE, FONT_SIZE, DEFAULT_FONT, colsFor } from "./term-style.js";
import { boardLines, FRAMES, FRAME_MS } from "./term-lines.js";
import { barHandlers, fontPanel } from "./buttons.js";
import { barModel, barWidth } from "./bar-model.js";
import { renderBar } from "./bar.js";
import { pastVisible, pastText } from "./buttons-state.js";
import { attachClick, attachName } from "./detail-view.js";
import { renderDiagram } from "./diagram-view.js";

export const SPIN = [...FRAMES];
const PAD = 10; // px left and right of the text
export const NO_HERE = "no agent in this terminal: click one"; // "This terminal" and the focused terminal has no agent
const SIDE = 10; // px the scrollbar takes

// One run of text: exactly as wide as its characters, so a glyph from a fallback font cannot move the line.
// gpui has no inverse text: an inverse run (a row flash) swaps its color and the pane background, as a terminal does.
const runEl = (r, id, target, ctx) => {
  const look = (el) => (r.inv ? el.bg(r.c).text_color(PALETTE.bg) : el.text_color(r.c)).when(r.bold === true, (e) => e.font_bold());
  const el = (r.spin ? look(div()).frames(SPIN, FRAME_MS) : look(div()).child(r.t)).w(r.t.length * ctx.font.cell).flex_none();
  return r.name ? attachName(el.id(id), target, ctx) : el;
};

const lineEl = (l, i, ctx) => {
  const el = h_flex().h(ctx.font.line).flex_none().items_center().whitespace_nowrap()
    .children(l.runs.map((r, j) => runEl(r, `ln${i}-${j}`, l.target, ctx)));
  return l.target ? attachClick(el.id(`ln${i}`), l.target, ctx) : el;
};

// The bar is the first child and outside the scroll area: no content, view or label can move it (ss-3in.43).
export function renderBoard(model, c) {
  const ctx = { ...c, font: { size: FONT_SIZE, ...(c.font || DEFAULT_FONT) } };
  const F = ctx.font;
  const cols = colsFor(ctx.width - SIDE, PAD, F.cell);
  const { head, body, foot } = boardLines(model, { cols, now: ctx.now, motion: ctx.motion });
  // The bar (ss-3in.48): two fixed rows; before the first layout (width 0) the full labels.
  const bar = barModel({ view: ctx.view, board: model, past: pastVisible(model), overlay: ctx.overlay, fontMenu: ctx.fontMenu === true,
    width: ctx.width > 0 ? barWidth(ctx.width) : Infinity });
  const h = barHandlers(model, ctx);
  const list = ctx.view.mode === "diagram" ? [renderDiagram(model, ctx, cols)] : body.map((l, i) => lineEl(l, i, ctx));
  return v_flex().flex_1().min_h(0).bg(PALETTE.bg).font_family(F.family).text_size(F.size).line_height(F.line / F.size).text_color(PALETTE.text)
    .px(PAD).pt(6).pb(6)
    .child(renderBar(bar, h))
    .when(ctx.fontMenu === true, (el) => el.child(fontPanel(ctx, h)))
    .children(head.map((l, i) => lineEl(l, `h${i}`, ctx)))
    .when(ctx.view.scope === "terminal" && !model.spaces.length, (el) => el.child(div().h(F.line).text_color(PALETTE.muted).child(NO_HERE)))
    .when(pastVisible(model), (el) => el.child(div().h(F.line).text_color(PALETTE.muted).child(pastText(model))))
    .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().mode("always")
      .children(list)
      .children(ctx.view.mode === "diagram" ? [] : foot.map((l, i) => lineEl(l, `f${i}`, ctx))));
}
