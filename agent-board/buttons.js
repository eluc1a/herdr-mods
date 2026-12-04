// The actions of the board's buttons and the font panel. The bar itself is bar-model.js (labels, widths, tiers) and bar.js
// (drawing), two fixed rows (ss-3in.48). The /board plugin shows these actions as key hints (register.tsx:810-839); here every
// action is a button with a border at rest. No hot keys (owner, 2026-10-30).
import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { run, closeOverlay, props, notify, hc, focused } from "herdr";
import { PALETTE as C, FONT, FONT_SIZE, CELL, LINE_H, LINE_MULT, SIZE_MIN, SIZE_MAX } from "./term-style.js";
import { renderMotionToggle } from "./bar.js";
import { fontMatch, currentFirst, sessionTerminals, handoffTarget, handoffArgs, handoffError, buttonWidth } from "./buttons-state.js";

// One bordered button, in the board's own colors. labels: every label this button can show (its width fits the longest).
export const button = (id, label, onClick, labels = [label], disabled = false) =>
  div().id(id).w(buttonWidth(labels, CELL)).h(LINE_H + 6).flex_none().flex().items_center().justify_center().rounded(4).border(1)
    .border_color(C.muted).text_color(C.text).whitespace_nowrap()
    .when(disabled, (el) => el.opacity(0.4))
    .when(!disabled, (el) => el.cursor_pointer().on_click(onClick))
    .child(label);

// The plugin runs `/relay now` in its Claude Code session and shows an error as `handoff: <error>` (register.tsx:835-839).
// Here herdr-core types it into the session terminal (buttons-state.js handoffArgs).
const say = (body) => notify({ title: "handoff", body, level: "error" });
export const handoff = async (model) => {
  const terminal = handoffTarget(model, focused()?.terminal ?? null);
  if (!terminal) return say("handoff: click the Claude Code terminal to hand off, then press handoff");
  try {
    const r = await hc(handoffArgs(terminal));
    if (r.code !== 0) say(`handoff: ${handoffError(r)}`);
  } catch (e) { say(`handoff: ${String(e?.message || e)}`); }
};

// The actions of the bar (bar.js renderBar calls handlers[press.action](cx) or setView(patch, cx)). Behavior as before ss-3in.48.
export const barHandlers = (model, ctx) => ({
  setView: (patch, cx) => ctx.setView(patch, cx),
  clearDone: () => sessionTerminals(model).forEach((x) => ctx.clearEnded(x)),
  handoff: () => void handoff(model),
  toggleFonts: (cx) => ctx.toggleFonts(cx),
  openBoard: () => ctx.openBoard(),
  closeBoard: () => (ctx.overlay ? closeOverlay(props().overlay) : run("layout.hide", { id: "board-panel" })),
});

// The font list under the bar (opened by the font button): every family that keeps the cell grid, each in its own font.
// The current font comes first, marked ✓ and lit: gpui-kit cannot set a scroll position, so a first place keeps it in view.
// ctx.fonts = { list: [{ family, cell, line }] | null (measuring), error: string | null }. ctx.fontInput: the search field's
// InputState (main.js init), ctx.fontQuery: its text. Typing filters; picking stays a click on a bordered row (no key actions).
// The list scrolls inside a definite height (FONT_ROWS rows). A max_h scroll area took its content height and the clip cut it
// at 10 rows with nothing to scroll (owner: "how do i see the rest of the fonts?"); every working scroll area in the Herdr mods
// has a definite height (changes/main.js h(...), or flex_1 + min_h(0)).
export const FONT_ROWS = 10;
const ROW_H = LINE_H + 6;
// h: the bar handlers (barHandlers); the motion toggle uses h.setView.
export function fontPanel(ctx, h) {
  const { list, error } = ctx.fonts || {};
  const fonts = currentFirst(fontMatch(list || [], ctx.fontQuery), ctx.font.family);
  const text = (color, t) => div().h(ROW_H).flex_none().flex().items_center().text_color(color).child(t);
  // A fixed height: the field and the list start at the same place every time, and a filter does not move the board below.
  const scroll = v_flex().id("font-list").flex_none().h(FONT_ROWS * (ROW_H + 4)).mb(6)
    .overflow_y_scrollbar().mode("always").gap(4).pr(12)
    .when(Boolean(error), (el) => el.child(text(C.failed, `fonts: ${error}`)))
    .when(!list && !error, (el) => el.child(text(C.muted, "measuring the monospaced fonts…")))
    .when(Array.isArray(list) && !list.length, (el) => el.child(text(C.muted, "no font on this Mac keeps the cell grid")))
    .when(Array.isArray(list) && list.length > 0 && !fonts.length, (el) => el.child(text(C.muted, `no font matches "${ctx.fontQuery}"`)))
    .children(fonts.map((f, i) => {
      const on = f.family === ctx.font.family;
      return div().id(`font-${i}`).h(ROW_H).flex_none().flex().items_center().px(8).rounded(4).border(1)
        .border_color(on ? C.working : C.muted).text_color(C.text).whitespace_nowrap().cursor_pointer()
        .font_family(f.family).on_click((_e, cx) => ctx.setFont(f, cx)).child(on ? `✓ ${f.family}` : f.family);
    }));
  const size = ctx.font.size ?? FONT_SIZE;
  return v_flex().id("font-pick").flex_none().gap(4).font_family(FONT).text_size(FONT_SIZE).line_height(LINE_MULT)
    // The size: "−", the size, "+", each a fixed width; at an end of the range its button stays, disabled. Then "✓ Motion".
    .child(h_flex().id("font-size").gap(6).items_center().flex_wrap() // the panel row wraps on a very narrow board; the bar never does
      .child(button("font-smaller", "−", (_e, cx) => ctx.setFontSize(size - 1, cx), ["−"], size <= SIZE_MIN))
      .child(div().w(buttonWidth(["20 px"], CELL)).flex_none().flex().justify_center().text_color(C.text).child(`${size} px`))
      .child(button("font-bigger", "+", (_e, cx) => ctx.setFontSize(size + 1, cx), ["+"], size >= SIZE_MAX))
      .child(div().flex_1().min_w(0))
      .child(renderMotionToggle(ctx.motion, h)))
    .when(Boolean(ctx.fontInput), (el) => el.child(Input.new(ctx.fontInput).id("font-search").h(ROW_H + 4).flex_none().px(8).rounded(4)
      .border_1().border_color(C.muted).bg(C.bg).text_size(FONT_SIZE).text_color(C.text)))
    .child(scroll);
}
