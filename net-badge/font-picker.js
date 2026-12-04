import { div, uniform_list } from "gpui-kit";
import { v_flex, Scrollbar } from "gpui-base";

export const ROW_H = 24;
export const ROWS_SHOWN = 8;
const key = (row) => `f:${row.value}`; // the default row has the value "", so the key needs a prefix

// The list under the font field: about 8 rows, each drawn in its own font.
// scroll: a VirtualListScrollHandle. onPick(row, cx), onOutside(event, cx): the view decides what they do.
// A virtual list takes one click handler (on_item_click), not one per row.
export function fontList(t, rows, hi, scroll, onPick, onOutside) {
  const listBox = () => uniform_list("font-list", rows.length, (i) => key(rows[i]), (range) => {
    const out = [];
    for (let i = range.start; i < range.end && i < rows.length; i++) {
      const row = rows[i];
      out.push(div().h(ROW_H).px(8).flex().items_center().rounded(4).bg(i === hi ? t.selected : t.raised)
        .hover((s) => s.bg(t.hover)).cursor_pointer().when(row.value !== "", (el) => el.font_family(row.value)).child(row.label));
    }
    return out;
  }).track_scroll(scroll).on_item_click((k, cx) => { const row = rows.find((r) => key(r) === k); if (row) onPick(row, cx); }).size_full();
  // 0 rows: one muted line and no uniform_list (the kit measures the first row, so 0 items is untested)
  const body = rows.length === 0
    ? div().h(ROW_H).px(8).flex().items_center().text_color(t.dim).child("No match")
    : div().relative().h(ROW_H * ROWS_SHOWN).child(listBox()).child(Scrollbar.vertical("font-list").absolute().inset_0());
  return v_flex().w(300).p(4).rounded(6).border(1).border_color(t.border).bg(t.raised).on_mouse_down_out((e, cx) => onOutside(e, cx))
    .child(body);
}
