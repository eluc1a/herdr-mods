// The view of the button bar (ss-3in.48). The model (bar-model.js) decides labels, widths and states; this file only draws.
// renderBar(model, handlers, font?) -> element. handlers = { setView(patch, cx), clearDone(), handoff(), toggleFonts(cx), openBoard(), closeBoard() }.
// The bar keeps the plugin font and size, so the font choice of the board cannot move a button.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { FONT, FONT_SIZE, LINE_MULT, PALETTE as C } from "./term-style.js";
import { BTN_GAP, BTN_H, look, motionToggle } from "./bar-model.js";

const edge = (el, side) => (side === "l" ? el.rounded_l(4) : side === "r" ? el.rounded_r(4) : el.rounded(4));

function button(b, h) {
  const k = look(b);
  const click = b.press && !b.disabled ? (_e, cx) => (b.press.patch ? h.setView(b.press.patch, cx) : h[b.press.action](cx)) : null;
  return edge(div().id(b.id).w(b.w).h(BTN_H).flex_none().flex().items_center().justify_center(), b.side)
    .border(1).border_color(k.border).text_color(k.text).whitespace_nowrap()
    .when(Boolean(k.fill), (el) => el.bg(k.fill))
    .when(b.disabled === true, (el) => el.opacity(k.opacity))
    .when(Boolean(click), (el) => el.cursor_pointer().on_click(click))
    .child(b.label);
}

const item = (b, h) => (b.kind === "text"
  ? div().w(b.w).h(BTN_H).flex_none().flex().items_center().text_color(C.muted).whitespace_nowrap().child(b.label)
  : button(b, h));
const group = (g, h) => h_flex().gap(g.type === "seg" ? 0 : BTN_GAP).flex_none().items_center().children(g.items.map((b) => item(b, h)));

export function renderBar(model, h) {
  return v_flex().id("bar").flex_none().gap(4).pb(6).font_family(FONT).text_size(FONT_SIZE).line_height(LINE_MULT)
    .children(model.rows.map((r) => h_flex().id(r.id).gap(model.gg).items_center().flex_none()
      .children(r.left.map((g) => group(g, h)))
      .child(div().flex_1().min_w(0))
      .child(group(r.right, h))));
}

// The "✓ Motion" toggle for the font panel: the same look and size as every bar button.
export const renderMotionToggle = (motion, h) => button(motionToggle(motion), h);
