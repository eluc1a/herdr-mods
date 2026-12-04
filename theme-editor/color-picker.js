// Copied from net-badge/color-picker.js (a mod cannot import another mod). Changes: one focus handle per key, the field fills its row, write gets the cx.
import { div, Background, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, Popup, Slider, SliderState, SliderTrack, SliderIndicator, SliderThumb } from "gpui-base";
import { hexToHsv, hsvToHex, swatchColors } from "./model.js";

const SQ_W = 220, SQ_H = 140, SW = 18, SW_GAP = 4, SW_COLS = 10, SW_MAX = 2 * SW_COLS;
const PRESS_MS = 150; // the outside-press and the field-press of one click reach us in either order
const FIXED = ["#ff0000", "#ff8000", "#ffff00", "#80ff00", "#00ff00", "#00ff80", "#00ffff", "#0080ff", "#0000ff", "#8000ff", "#ff00ff", "#ff0080"];
const RAINBOW = ["#ff0000", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff", "#ff0000"];
const DEFAULT = { h: 0, s: 1, v: 1 }; // the point shown for an empty or invalid hex

// A gradient fills a painted path: .bg() does not take one, and a gradient has two stops only.
let rect = null;
function paint(angle, from, to) {
  rect ??= PathBuilder.fill().add_polygon([[0, 0], ["100%", 0], ["100%", "100%"], [0, "100%"]], true).build();
  return window.paint_path(rect, Background.linear_gradient(angle, from, to)).absolute().inset_0();
}

const recent = (at) => Date.now() - at < PRESS_MS;

// The color popup of the editor. One popup is open at a time (key: the field it edits, else null).
// It keeps its own h, s, v, so a drag to black or gray does not lose the hue. The hex is read back
// only when it differs from the hex the picker wrote last (this.last).
// keys: every field key. io: { read(key) -> the field text, write(key, hex, cx), onOpen() }. The view notifies after a call to close().
export class ColorPicker {
  constructor(cx, io, keys) {
    this.io = io; this.key = null; this.dragging = false; this.last = "";
    Object.assign(this, DEFAULT);
    this.closedKey = this.pressKey = null; this.closedAt = this.pressAt = 0;
    this.focus = Object.fromEntries(keys.map((k) => [k, cx.focus_handle()])); // Esc reaches the field that holds the keyboard
    this.hue = SliderState.new({ min: 0, max: 360, step: 1, value: 0 });
    // set_value fires change: the rounded values are equal then, so only a real move of the slider writes
    this.hue.on("change", (val, cx) => {
      const h = Array.isArray(val) ? val[0] : val;
      if (this.key && Math.round(h) !== Math.round(this.h)) { this.h = h; this.emit(cx); }
    });
  }

  emit(cx) { this.last = hsvToHex(this.h, this.s, this.v); this.io.write(this.key, this.last, cx); cx.notify(); }

  set(c) { this.h = c.h; this.s = c.s; this.v = c.v; this.hue.set_value(Math.round(c.h)); }

  open(key, focus) {
    this.io.onOpen();
    this.key = key; this.dragging = false;
    const text = this.io.read(key).trim().toLowerCase(), c = hexToHsv(text);
    if (!c) { this.set(DEFAULT); this.last = ""; } // nothing is written until the first action
    else if (text !== this.last) { this.set(c); this.last = text; }
    if (focus) this.focus[key].focus();
  }

  close() { this.key = null; this.dragging = false; this.last = ""; }

  // The field text changed while the popup is open: move the ring and the slider (not for our own write).
  sync(text) {
    const v = text.trim().toLowerCase(), c = hexToHsv(v);
    if (c && v !== this.last) { this.set(c); this.last = v; }
  }

  // A press on the color box or on the hex field of key. The outside handler may run first or second.
  press(key, isBox, cx) {
    if (this.closedKey === key && recent(this.closedAt)) {
      this.closedKey = null;
      if (!isBox) this.open(key, false); // a press on the hex field keeps the popup, and the field keeps the keyboard
    } else {
      this.pressKey = key; this.pressAt = Date.now();
      if (isBox) { if (this.key === key) this.close(); else this.open(key, true); }
    }
    cx.notify();
  }

  outside(key, cx) {
    if (this.key !== key || (this.pressKey === key && recent(this.pressAt))) return;
    this.close(); this.closedKey = key; this.closedAt = Date.now(); cx.notify();
  }

  point(e, cx) {
    const p = e.local_position;
    if (!p) return;
    this.s = Math.min(1, Math.max(0, p.x / SQ_W)); this.v = 1 - Math.min(1, Math.max(0, p.y / SQ_H));
    this.emit(cx);
  }

  up(cx) { this.dragging = false; cx.notify(); }

  pickSwatch(hex, cx) { this.set(hexToHsv(hex)); this.emit(cx); }

  swatches(t, entries) {
    const colors = swatchColors(entries, FIXED, SW_MAX);
    const rows = [];
    for (let i = 0; i < colors.length; i += SW_COLS) rows.push(colors.slice(i, i + SW_COLS));
    return v_flex().gap(SW_GAP).children(rows.map((row, r) => h_flex().gap(SW_GAP).children(row.map((c) =>
      div().id(`cp-sw-${c}`).size(SW).flex_none().rounded(3).border(1).border_color(t.border).bg(c).cursor_pointer()
        .on_mouse_down("left", (_e, cx) => this.pickSwatch(c, cx))))));
  }

  content(t, entries, key) {
    const pure = hsvToHex(this.h, 1, 1);
    const square = div().id("cp-square").relative().flex_none().w(SQ_W).h(SQ_H).cursor_pointer()
      .on_mouse_down("left", (e, cx) => { this.dragging = true; this.point(e, cx); })
      .on_mouse_move((e, cx) => { if (this.dragging) this.point(e, cx); })
      .on_mouse_up("left", (_e, cx) => this.up(cx))
      .child(paint(90, "#ffffff", pure))
      .child(paint(180, "#00000000", "#000000"))
      .child(div().absolute().left(this.s * SQ_W - 6).top((1 - this.v) * SQ_H - 6).size(12).rounded(6).border(2).border_color("#ffffff"));
    const rainbow = h_flex().absolute().inset_0().rounded(4).overflow_hidden().children(RAINBOW.slice(1).map((c, i) =>
      div().relative().flex_1().h_full().child(paint(90, RAINBOW[i], c))));
    const slider = Slider.new(this.hue).child(SliderTrack.new(this.hue).flex().items_center().h(24).w_full().child(
      SliderIndicator.new(this.hue).relative().w_full().h(8).rounded(4).child(rainbow)
        .child(SliderThumb.new(this.hue).size(16).rounded(8).bg(pure).border(2).border_color("#ffffff").ml(-8))));
    return v_flex().id("cp-root").w(SQ_W + 16).p(8).gap(8).rounded(6).border(1).border_color(t.border).bg(t.raised)
      .on_mouse_down_out((_e, cx) => this.outside(key, cx))
      .on_mouse_up("left", (_e, cx) => this.up(cx))
      .on_hover((hovered, cx) => { if (!hovered && this.dragging) this.up(cx); })
      .child(this.swatches(t, entries))
      .child(square).child(slider);
  }

  // The color box and the hex input of one field. box: the swatch element. entries: the other profiles.
  field(key, t, box, input, entries) {
    const content = this.key === key ? this.content(t, entries, key) : null;
    const trigger = div().id(`cp-box-${key}`).cursor_pointer().on_mouse_down("left", (_e, cx) => this.press(key, true, cx)).child(box);
    return h_flex().id(`cp-field-${key}`).flex_1().min_w(0).gap(8).items_center().track_focus(this.focus[key])
      .on_key_down((e, cx) => { if (e.keystroke === "escape" && this.key === key) { this.close(); cx.stop_propagation(); cx.notify(); } })
      .on_mouse_up("left", (_e, cx) => { if (this.dragging) this.up(cx); })
      .child(Popup.new(`cp-popup-${key}`, trigger).anchor("bottom_left").when(content !== null, (el) => el.content(content)))
      .child(div().flex_1().min_w(0).flex().on_mouse_down("left", (_e, cx) => this.press(key, false, cx)).child(input));
  }
}
