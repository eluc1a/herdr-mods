// Bead detail panel of the beads mod (ss-3in.41): a copy of the ExampleApp Beads Board side panel,
// src/app/dashboard/beads/BeadsBoard.svelte:228-303 (+ its CSS :469-545) inside src/lib/components/SidePanel.svelte.
// Tokens (src/lib/styles/tokens.css) -> Herdr theme(): --color-text -> foreground, -text-secondary -> muted,
// -text-muted -> dim, -surface-raised -> raised, -border -> border, -border-control -> input, -hover -> hover.
// Sizes are the token px: --text-xs 12, --text-sm 13, --text-md 14, --space-1..4 4/8/12/16, --radius-sm 6, line-height 1.45.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { deriveStates } from "./model.js";

// --side-panel-width (tokens.css:116).
export const WIDTH = 320;
// -apple-system and ui-monospace as CoreText names them (the system UI font and the system monospaced font, SF Mono).
export const SANS = ".AppleSystemUIFont", MONO = ".AppleSystemUIFontMonospaced";

// Panel width as SidePanel.svelte:25-29 and resize.ts: 240 px up to min(720, row - 360), 320 when never resized.
export const MIN = 240;
export const maxWidth = (row) => Math.max(MIN, Math.min(720, (row || 1000) - 360));
/** resize.ts:4 clampWidth(): rounds `v` into min..max; a missing or bad value gives `def`. */
export function clampWidth(v, min, max, def) {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : def;
  return Math.max(min, Math.min(max, n));
}
/** resize.ts:23 dragWidth(): the width while the pointer is at `x` after a drag from `x0` at width `w0`. */
export const dragWidth = (w0, x0, x, min, max, dir = 1) => clampWidth(w0 + dir * (x - x0), min, max, w0);

// The resize state `r` lives on the view: { saved: px | undefined, drag: {x, w} | null, row: px, hover: bool }.
const KEY = "detail-width";
export const loadWidth = (store) => { try { const v = Number(store?.getItem(KEY)); return v > 0 ? v : undefined; } catch { return undefined; } };
export const panelWidth = (r) => (r.saved === undefined ? WIDTH : clampWidth(r.saved, MIN, maxWidth(r.row), MIN));
/** Handle press: a drag starts; the second press of a double-click goes back to 320 and forgets the saved width. */
export function resizeDown(r, x, clicks, store) {
  if (clicks === 2) {
    r.drag = null; r.saved = undefined;
    try { store?.removeItem(KEY); } catch {}
  } else r.drag = { x, w: panelWidth(r) };
}
/** Pointer move anywhere in the mod: the panel is on the right of its handle, so moving left widens it (dir -1). */
export function resizeMove(r, x) {
  if (!r.drag) return false;
  r.saved = dragWidth(r.drag.w, r.drag.x, x, MIN, maxWidth(r.row), -1);
  return true;
}
/** Pointer up (or the pointer leaves the mod): the drag ends and the width is saved, as setPaneWidth(px, true). */
export function resizeUp(r, store) {
  if (!r.drag) return false;
  r.drag = null;
  try { if (r.saved !== undefined) store?.setItem(KEY, String(Math.round(r.saved))); } catch {}
  return true;
}
// stateInfo(s).label (src/app/dashboard/beads/model.ts:8-15).
export const LABEL = { in_progress: "In progress", ready: "Ready", blocked: "Blocked", deferred: "Deferred", closed: "Closed" };
const label = (s) => LABEL[s ?? ""] ?? s ?? "Unknown";

/** Ids linked to `id`: its blockers, what it blocks, and its children (model.ts:44 relations()). */
export function relations(issues, id) {
  const self = issues.find((i) => i.id === id);
  return {
    blockedBy: (self?.dependencies ?? []).filter((d) => d.type === "blocks").map((d) => d.depends_on_id),
    blocks: issues.filter((i) => (i.dependencies ?? []).some((d) => d.type === "blocks" && d.depends_on_id === id)).map((i) => i.id),
    children: issues.filter((i) => i.parent === id).map((i) => i.id),
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** BeadsBoard.svelte:172 when(): toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) in the en-US
 *  locale of this Mac, written out because QuickJS has no Intl. "Nov 1, 2026, 3:04 PM". */
export function when(t) {
  if (!t) return null;
  const d = new Date(t), h = d.getHours();
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}, ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** white-space: pre-wrap: every newline breaks the line, a last newline adds no line. */
export const lines = (s) => String(s).replace(/\n$/, "").split("\n");

/** What the panel shows for `sel`, in the order of BeadsBoard.svelte:278-299. */
export function detailContent(sel, issues, states = deriveStates(issues)) {
  const byId = new Map(issues.map((i) => [i.id, i]));
  const rel = relations(issues, sel.id);
  const link = (id) => ({ id, title: byId.get(id)?.title ?? "(missing)", state: states.get(id), missing: !byId.has(id) });
  const text = (title, body) => (body ? [{ kind: "text", title, lines: lines(body) }] : []);
  const links = (title, ids) => [{ kind: "links", title, links: ids.map(link) }];
  const done = rel.children.filter((c) => states.get(c) === "closed").length;
  return {
    id: sel.id,
    title: sel.title,
    state: states.get(sel.id),
    label: label(states.get(sel.id)),
    badges: [sel.issue_type, `P${sel.priority}`, ...(sel.labels ?? [])],
    facts: [["Assignee", sel.assignee], ["Created", when(sel.created_at)], ["Updated", when(sel.updated_at)], ["Closed", when(sel.closed_at)]].filter(([, v]) => v),
    sections: [
      ...text("Close reason", sel.close_reason),
      ...text("Description", sel.description),
      ...text("Acceptance criteria", sel.acceptance_criteria),
      ...text("Design", sel.design),
      ...text("Notes", sel.notes),
      ...(sel.parent && byId.has(sel.parent) ? links("Epic", [sel.parent]) : []),
      ...(rel.children.length ? links(`Children · ${done}/${rel.children.length} closed`, rel.children) : []),
      ...links("Blocked by", rel.blockedBy),
      ...links("Blocks", rel.blocks),
    ],
  };
}

/**
 * The panel right of the board. It is always there so its width can slide like SidePanel's grid column
 * (0 when no bead is selected). `color(state)` is the board's state color, `onSelect(id, cx)` selects a
 * linked bead, `onClose(cx)` clears the selection. `r` is the resize state (see resizeDown), `store` localStorage.
 */
export function beadDetail({ t, issues, id, color, onSelect, onClose, r = { row: 0 }, store }) {
  const sel = id ? issues.find((i) => i.id === id) : null;
  const w = panelWidth(r), hex = (c, a) => (/^#[0-9a-f]{6}$/i.test(c) ? c + a : null);
  // SidePanel.svelte:69-90: the column slides over --duration-normal (not while a drag resizes it); aside is raised,
  // its border only while open; the body font is -apple-system (global.css:15).
  const panel = v_flex().id("bead-detail").relative().flex_none().h_full().min_h(0).w(sel ? w : 0).overflow_hidden()
    .bg(t.raised).text_color(t.foreground).font_family(SANS).text_size(13).line_height(1.45)
    .when(!r.drag, (e) => e.transition("width", { duration: 180, easing: "ease-out" }))
    .when(!!sel, (e) => e.border_l_1().border_color(t.border));
  if (!sel) return panel;
  const c = detailContent(sel, issues);
  // StatusDot.svelte:22-28 and BeadsBoard.svelte:539-545: an 8 px dot in the state color.
  const dot = (state) => div().flex_none().w(8).h(8).rounded_full().bg(color(state));
  // BeadsBoard.svelte:480-485 h4.
  const h4 = (s) => div().mt(8).text_size(12).font_medium().text_color(t.muted).child(s);
  // Badge.svelte:15-26.
  const badge = (s) => h_flex().flex_none().items_center().h(18).px(4).border_1().border_color(t.border).rounded(4)
    .text_size(12).font_medium().text_color(t.muted).whitespace_nowrap().child(String(s ?? ""));
  // BeadsBoard.svelte:177-194 links() and :508-538 .links button.
  const linkRow = (l, key) => h_flex().id(`detail-link-${key}`).items_center().gap(8).w_full().min_h(22).p(4).rounded(6).cursor_pointer()
    .when(!l.missing, (e) => e.hover((s) => s.bg(t.hover)).on_click((_e, cx) => onSelect(l.id, cx)))
    .child(dot(l.state))
    .child(div().flex_none().font_family(MONO).text_size(12).text_color(t.dim).child(l.id))
    .child(div().min_w(0).truncate().child(l.title));
  const section = (s, n) => s.kind === "text"
    // .text: white-space pre-wrap, one element per line; an empty line keeps its height.
    ? [h4(s.title), v_flex().children(s.lines.map((l) => div().child(l || " ")))]
    : [h4(s.title), s.links.length ? v_flex().children(s.links.map((l, k) => linkRow(l, `${n}-${k}`)))
      : div().text_size(12).text_color(t.dim).child("None")];
  const active = hex(t.foreground, "14"), focus = hex(t.accent, "bf") ?? t.accent, lit = r.hover || !!r.drag;
  return panel.child(v_flex().flex_none().w(w).h_full().min_h(0).p(16)
    // SidePanel.svelte:56-59,96-105: id as the h3 title, ghost icon button with Lucide X (Button.svelte:36-47,64-82).
    .child(h_flex().flex_none().items_center().justify_between().mb(12)
      .child(div().text_size(14).font_medium().child(c.id))
      .child(h_flex().id("detail-close").flex_none().w(22).h(22).items_center().justify_center().rounded(6)
        .border_1().border_color(t.input).hover((s) => s.bg(t.hover))
        // --color-active is the text color at 8 % in both themes.
        .when(!!active, (e) => e.active((s) => s.bg(active)))
        .on_click((_e, cx) => onClose(cx))
        .child(svg("mods/workspace-chrome/x.svg").size(14).flex_none().text_color(t.foreground))))
    // BeadsBoard.svelte:469-475 .side: column, gap --space-2, scrolls.
    .child(v_flex().id("bead-detail-body").flex_1().min_h(0).overflow_y_scrollbar().gap(8)
      // :476-485 h4.name: --text-md semibold, h4 color and margin.
      .child(div().mt(8).text_size(14).font_semibold().text_color(t.muted).child(c.title))
      // :486-491 .meta: wrap, gap --space-1 --space-2.
      .child(h_flex().flex_wrap().items_center().gap_x(8).gap_y(4)
        .child(h_flex().flex_none().items_center().gap(4).text_size(12).whitespace_nowrap()
          .child(dot(c.state)).child(div().text_color(t.muted).child(c.label)))
        .children(c.badges.map(badge)))
      // :492-503 dl: grid max-content 1fr, gap --space-1 --space-3; dt muted. Two columns of single-line rows.
      .child(h_flex().gap(12)
        .child(v_flex().flex_none().gap(4).children(c.facts.map(([k]) => div().text_color(t.dim).child(k))))
        .child(v_flex().flex_1().min_w(0).gap(4).children(c.facts.map(([, v]) => div().child(v)))))
      .children(c.sections.flatMap(section))))
    // ResizeHandle.svelte (variant edge, dir -1): an 8 px hit area on the left edge, a 2 px --color-border-control
    // line at rest, filled with --color-focus (accent at 75 %) on hover and while dragging; double-click resets.
    .child(div().id("detail-resize").absolute().top(0).bottom(0).left(0).w(8).cursor_col_resize().when(lit, (e) => e.bg(focus))
      .on_hover((h, cx) => { r.hover = h; cx.notify(); })
      .on_mouse_down("left", (e, cx) => { resizeDown(r, e.position.x, e.click_count, store); cx.notify(); })
      .child(div().absolute().top(0).bottom(0).left(3).w(2).bg(lit ? focus : t.input)));
}
