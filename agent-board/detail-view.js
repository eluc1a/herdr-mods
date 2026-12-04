// Row detail and click of the Herdr agent board (bead ss-3in.26). list-view.js calls these at every main row, card and row.
// target = { kind: 'main' | 'card' | 'row', id, terminal, row }.
// A click handler gets (event, cx): it passes its own cx on and never keeps it. No hot keys: every action is a click.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { closeOverlay, props } from "herdr";
import { detailRows, toggleOpen } from "./detail.js";

const HEAD_W = 56; // px of the 8 character head column (12 px text)

// The extra lines under a row (its open detail). Returns an array of elements.
export const detailLines = (row, ctx) => {
  if (!row.isOpen) return [];
  const { t } = ctx;
  return detailRows(row, ctx.now).map((r) => h_flex().gap(6).flex_1().min_w(0).text_size(12)
    .child(div().w(HEAD_W).flex_none().text_color(t.dim).child(r.head))
    .child(div().flex_1().min_w(0).truncate().text_color(t[r.colorKey]).child(r.value))
    .when(r.tail !== "", (el) => el.child(div().flex_none().text_color(t.muted).child(r.tail))));
};

// Focuses the terminal of the session. False when there is none, or when Herdr cannot find it (no error shows).
function jump(terminal, ctx) {
  if (!terminal) return false;
  try { ctx.focus(terminal); } catch { return false; }
  return true;
}

// Makes the element react to a click anywhere on it: focus the terminal of its session. The overlay closes, so the jump is visible.
// The handler stops the click, so the card around a row does not run it again.
export const attachClick = (el, target, ctx) => el.hover((s) => s.bg(ctx.t.hover)).cursor_pointer().on_click((_e, cx) => {
  cx.stop_propagation();
  if (jump(target.terminal, ctx) && ctx.overlay) closeOverlay(props().overlay);
});

// The name of a main row or a row: open or fold its detail, and focus the terminal. The overlay stays open so the detail stays readable.
export const attachName = (el, target, ctx) => el.cursor_pointer().on_click((_e, cx) => {
  cx.stop_propagation();
  ctx.setView({ open: toggleOpen(ctx.view.open, target.id) }, cx);
  jump(target.terminal, ctx);
});
