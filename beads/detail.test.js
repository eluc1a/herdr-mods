// detail.js against the old ExampleApp Beads Board (ss-3in.41): helpers vs src/app/dashboard/beads/model.ts and
// toLocaleString, and the drawn panel vs BeadsBoard.svelte / SidePanel.svelte CSS, through a recording gpui stub.
import nodeTest from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir } from "node:os";

// The old board sources live in the ExampleApp checkout. Without it, every test here skips.
const SS = process.env.EXAMPLEAPP_DIR || `${homedir()}/dev/exampleapp`;
const haveOld = existsSync(`${SS}/src/app/dashboard/beads/model.ts`);
const test = haveOld ? nodeTest : nodeTest.skip;

// Each gpui call records itself: style calls in `s`, children in `kids`, the hover/active styles and the click handler.
globalThis.__el = (tag, arg) => {
  const n = { tag, arg, s: {}, kids: [] };
  const p = new Proxy(n, {
    get(o, k) {
      if (k in o || typeof k === "symbol") return o[k];
      if (k === "child") return (c) => (c != null && o.kids.push(c), p);
      if (k === "children") return (cs) => (o.kids.push(...cs.filter((c) => c != null)), p);
      if (k === "when") return (c, f) => (c ? f(p) : p);
      if (k === "hover" || k === "active") return (f) => ((o[k] = f(globalThis.__el("style")).s), p);
      if (k === "on_click") return (f) => ((o.click = f), p);
      return (...a) => ((o.s[k] = a.length ? (a.length > 1 ? a : a[0]) : true), p);
    },
  });
  return p;
};
const stub = "data:text/javascript," + encodeURIComponent(
  "export const div=()=>globalThis.__el('div');export const svg=(a)=>globalThis.__el('svg',a);" +
  "export const h_flex=()=>globalThis.__el('h_flex');export const v_flex=()=>globalThis.__el('v_flex');");
registerHooks({ resolve: (spec, ctx, next) => (spec === "gpui-kit" || spec === "gpui-base" ? { url: stub, shortCircuit: true } : next(spec, ctx)) });

const { relations, when, lines, detailContent, beadDetail, LABEL, WIDTH, SANS, MONO, MIN, maxWidth, clampWidth, dragWidth, loadWidth, panelWidth, resizeDown, resizeMove, resizeUp } = await import("./detail.js");
const old = haveOld && await import(`${SS}/src/app/dashboard/beads/model.ts`);
const oldResize = haveOld && await import(`${SS}/src/lib/components/resize.ts`);
const { deriveStates } = await import("./model.js");
const fixture = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url)));

const texts = (n) => (typeof n === "string" ? [n] : n.kids.flatMap(texts));
const find = (n, f) => (typeof n === "string" ? null : f(n) ? n : n.kids.reduce((r, k) => r || find(k, f), null));
const T = { raised: "#202020", border: "#303030", input: "#606060", hover: "#252525", foreground: "#f0f0e9", muted: "#a0a0a0", dim: "#909090", accent: "#b0e8bf" };
const color = (s) => `#c-${s}`;

test("relations: equal to the old model.ts relations() for every fixture bead", () => {
  for (const i of fixture) assert.deepEqual(relations(fixture, i.id), old.relations(fixture, i.id), i.id);
});

test("labels: equal to the old stateInfo() labels", () => {
  for (const s of old.STATES) assert.equal(LABEL[s], old.stateInfo(s).label);
});

test("when: equal to toLocaleString en-US medium date, short time, for every fixture date", () => {
  const dates = [...fixture.map((i) => i.updated_at), "2026-11-01T00:05:00Z", "2026-11-01T00:05:00", "2026-11-01T12:30:00", "2026-01-09T23:59:59Z"];
  for (const t of dates) assert.equal(when(t), new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }), t);
  assert.equal(when(undefined), null);
});

test("lines: pre-wrap line breaks", () => {
  assert.deepEqual(lines("a\n\n  b"), ["a", "", "  b"]);
  assert.deepEqual(lines("a\n"), ["a"]);
  assert.deepEqual(lines("a\n\n"), ["a", ""]);
});

const rich = (extra = {}) => [
  { id: "e", title: "Epic", status: "open", issue_type: "epic", priority: 1 },
  { id: "x", title: "Bead x", status: "in_progress", issue_type: "bug", priority: 0, labels: ["one", "two"], parent: "e",
    assignee: "user01", created_at: "2026-10-30T09:00:00Z", updated_at: "2026-11-01T15:04:00Z", closed_at: "2026-11-01T16:00:00Z",
    close_reason: "done", description: "line 1\n\nline 3", acceptance_criteria: "1. a", design: "d", notes: "n",
    dependencies: [{ depends_on_id: "e", type: "parent-child" }, { depends_on_id: "b", type: "blocks" }, { depends_on_id: "gone", type: "blocks" }], ...extra },
  { id: "b", title: "Blocker", status: "closed", issue_type: "task", priority: 2 },
  { id: "k1", title: "Kid 1", status: "closed", issue_type: "task", priority: 2, parent: "x" },
  { id: "k2", title: "Kid 2", status: "open", issue_type: "task", priority: 2, parent: "x", dependencies: [{ depends_on_id: "x", type: "blocks" }] },
];

test("detailContent: fields and sections in the order of BeadsBoard.svelte:278-299", () => {
  const c = detailContent(rich()[1], rich());
  assert.equal(c.id, "x");
  assert.equal(c.title, "Bead x");
  assert.equal(c.label, "In progress");
  assert.deepEqual(c.badges, ["bug", "P0", "one", "two"]);
  const at = (t) => new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  assert.deepEqual(c.facts, [["Assignee", "user01"], ["Created", at("2026-10-30T09:00:00Z")], ["Updated", at("2026-11-01T15:04:00Z")], ["Closed", at("2026-11-01T16:00:00Z")]]);
  assert.deepEqual(c.sections.map((s) => s.title),
    ["Close reason", "Description", "Acceptance criteria", "Design", "Notes", "Epic", "Children · 1/2 closed", "Blocked by", "Blocks"]);
  assert.deepEqual(c.sections[1].lines, ["line 1", "", "line 3"]);
  assert.deepEqual(c.sections.find((s) => s.title === "Blocked by").links,
    [{ id: "b", title: "Blocker", state: "closed", missing: false }, { id: "gone", title: "(missing)", state: undefined, missing: true }]);
  assert.deepEqual(c.sections.find((s) => s.title === "Blocks").links.map((l) => l.id), ["k2"]);
});

test("detailContent: empty fields hide their heading; Blocked by and Blocks stay with no links", () => {
  const c = detailContent({ id: "z", title: "Z", status: "open", issue_type: "task", priority: 3 }, [{ id: "z", status: "open" }]);
  assert.deepEqual(c.facts, []);
  assert.deepEqual(c.sections.map((s) => [s.title, s.links?.length]), [["Blocked by", 0], ["Blocks", 0]]);
});

test("detailContent: fixture beads keep the old relations, with Epic only for a known parent", () => {
  const states = deriveStates(fixture);
  for (const i of fixture) {
    const c = detailContent(i, fixture, states), r = old.relations(fixture, i.id);
    const ids = (t) => c.sections.find((s) => s.title.startsWith(t))?.links.map((l) => l.id);
    assert.deepEqual(ids("Blocked by"), r.blockedBy);
    assert.deepEqual(ids("Blocks"), r.blocks);
    assert.deepEqual(ids("Children") ?? [], r.children);
    assert.equal(!!ids("Epic"), !!(i.parent && fixture.some((j) => j.id === i.parent)));
  }
});

test("beadDetail: no selection draws a 0 px panel that slides", () => {
  const p = beadDetail({ t: T, issues: rich(), id: null, color });
  assert.equal(p.s.w, 0);
  assert.deepEqual(p.s.transition, ["width", { duration: 180, easing: "ease-out" }]);
  assert.equal(p.kids.length, 0);
  assert.equal(p.s.border_l_1, undefined);
});

test("beadDetail: SidePanel and side-panel CSS values", () => {
  const picked = [], closed = [];
  const p = beadDetail({ t: T, issues: rich(), id: "x", color, onSelect: (id) => picked.push(id), onClose: () => closed.push(1) });
  // aside: --side-panel-width, raised, 1 px border, --text-sm body, line-height 1.45.
  assert.equal(p.s.w, WIDTH);
  assert.equal(WIDTH, 320);
  assert.equal(p.s.bg, T.raised);
  assert.equal(p.s.border_color, T.border);
  assert.equal(p.s.text_size, 13);
  assert.equal(p.s.line_height, 1.45);
  assert.equal(p.s.font_family, ".AppleSystemUIFont");
  assert.equal(SANS, ".AppleSystemUIFont");
  assert.equal(MONO, ".AppleSystemUIFontMonospaced");
  const inner = p.kids[0];
  assert.equal(inner.s.p, 16);
  const [head, body] = inner.kids;
  assert.equal(head.s.mb, 12);
  assert.deepEqual(texts(head.kids[0]), ["x"]);
  assert.equal(head.kids[0].s.text_size, 14);
  assert.equal(head.kids[0].s.font_medium, true);
  const close = head.kids[1];
  assert.deepEqual([close.s.w, close.s.h, close.s.rounded, close.s.border_color], [22, 22, 6, T.input]);
  assert.equal(close.hover.bg, T.hover);
  assert.equal(close.active.bg, "#f0f0e914");
  assert.equal(close.kids[0].arg, "mods/workspace-chrome/x.svg");
  assert.equal(close.kids[0].s.size, 14);
  close.click(null, "cx");
  assert.equal(closed.length, 1);
  // .side: column, gap 8, scrolls.
  assert.equal(body.s.gap, 8);
  assert.equal(body.s.overflow_y_scrollbar, true);
  const [name, meta, dl, ...rest] = body.kids;
  assert.deepEqual([texts(name), name.s.text_size, name.s.font_semibold, name.s.text_color, name.s.mt], [["Bead x"], 14, true, T.muted, 8]);
  assert.deepEqual([meta.s.gap_x, meta.s.gap_y, meta.s.flex_wrap], [8, 4, true]);
  assert.deepEqual(texts(meta), ["In progress", "bug", "P0", "one", "two"]);
  const status = meta.kids[0];
  assert.deepEqual([status.s.gap, status.s.text_size, status.kids[0].s.w, status.kids[0].s.bg, status.kids[1].s.text_color], [4, 12, 8, "#c-in_progress", T.muted]);
  const badge = meta.kids[1];
  assert.deepEqual([badge.s.h, badge.s.px, badge.s.border_color, badge.s.rounded, badge.s.text_size, badge.s.font_medium, badge.s.text_color],
    [18, 4, T.border, 4, 12, true, T.muted]);
  assert.equal(dl.s.gap, 12);
  assert.deepEqual(texts(dl.kids[0]), ["Assignee", "Created", "Updated", "Closed"]);
  assert.equal(dl.kids[0].kids[0].s.text_color, T.dim);
  assert.equal(dl.kids[0].s.gap, 4);
  // Sections: h4 then body, h4 = mt 8, 12 px, medium, secondary.
  const heads = rest.filter((_, k) => k % 2 === 0);
  assert.deepEqual(heads.map((h) => texts(h)[0]),
    ["Close reason", "Description", "Acceptance criteria", "Design", "Notes", "Epic", "Children · 1/2 closed", "Blocked by", "Blocks"]);
  for (const h of heads) assert.deepEqual([h.s.mt, h.s.text_size, h.s.font_medium, h.s.text_color], [8, 12, true, T.muted]);
  assert.deepEqual(texts(rest[3]), ["line 1", " ", "line 3"]);
  // Link rows: dot, mono id, ellipsized title; click selects; a missing bead has no click.
  const row = find(rest[rest.length - 3], (n) => "click" in n);
  assert.deepEqual([row.s.gap, row.s.min_h, row.s.p, row.s.rounded, row.s.cursor_pointer, row.hover.bg], [8, 22, 4, 6, true, T.hover]);
  assert.deepEqual([row.kids[1].s.font_family, row.kids[1].s.text_size, row.kids[1].s.text_color, row.kids[2].s.truncate], [MONO, 12, T.dim, true]);
  assert.deepEqual(texts(row), ["b", "Blocker"]);
  row.click(null, "cx");
  assert.deepEqual(picked, ["b"]);
  const missing = rest[rest.length - 3].kids[1];
  assert.deepEqual(texts(missing), ["gone", "(missing)"]);
  assert.equal("click" in missing, false);
  assert.equal("hover" in missing, false);
});

test("beadDetail: no links shows None in muted 12 px", () => {
  const issues = [{ id: "z", title: "Z", status: "open", issue_type: "task", priority: 3 }];
  const body = beadDetail({ t: T, issues, id: "z", color }).kids[0].kids[1];
  const none = body.kids.filter((n) => texts(n)[0] === "None");
  assert.equal(none.length, 2);
  assert.deepEqual([none[0].s.text_size, none[0].s.text_color], [12, T.dim]);
});

test("beadDetail: every fixture bead draws", () => {
  for (const i of fixture) beadDetail({ t: T, issues: fixture, id: i.id, color });
});

test("width math: equal to the old resize.ts clampWidth() and dragWidth(); SidePanel max and default", () => {
  for (const v of [undefined, NaN, -5, 0, 239.6, 240, 333.4, 719.5, 720, 5000]) for (const max of [240, 440, 640, 720])
    assert.equal(clampWidth(v, MIN, max, MIN), oldResize.clampWidth(v, MIN, max, MIN), `${v} ${max}`);
  for (const w0 of [240, 320, 700]) for (const x of [0, 380, 500, 620, 2000])
    assert.equal(dragWidth(w0, 500, x, MIN, 640, -1), oldResize.dragWidth(w0, 500, x, MIN, 640, -1), `${w0} ${x}`);
  // SidePanel.svelte:28 max = max(240, min(720, (splitW || 1000) - 360)).
  assert.deepEqual([0, 500, 800, 1080, 1500].map(maxWidth), [640, 240, 440, 720, 720]);
  // SidePanel.svelte:29,92: never resized -> --side-panel-width 320; a saved width is clamped to the row.
  assert.equal(panelWidth({ row: 400 }), 320);
  assert.equal(panelWidth({ saved: 1000, row: 900 }), 540);
  assert.equal(panelWidth({ saved: 100, row: 900 }), 240);
});

test("resize: drag left widens and saves on release, double-click resets and forgets, as ResizeHandle dir -1", () => {
  const m = new Map(), store = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
  const r = { saved: loadWidth(store), drag: null, row: 1200 };
  assert.equal(r.saved, undefined);
  resizeDown(r, 900, 1, store);
  assert.deepEqual(r.drag, { x: 900, w: 320 });
  assert.equal(resizeMove(r, 800), true);
  assert.equal(r.saved, 420);
  resizeMove(r, 0);
  assert.equal(r.saved, 720);
  assert.equal(resizeUp(r, store), true);
  assert.equal(m.get("detail-width"), "720");
  assert.equal(resizeMove(r, 100), false);
  assert.equal(loadWidth(store), 720);
  resizeDown(r, 900, 2, store);
  assert.deepEqual([r.saved, r.drag, m.has("detail-width")], [undefined, null, false]);
  assert.equal(resizeUp(r, store), false);
  assert.equal(loadWidth({ getItem() { throw new Error("no storage"); } }), undefined);
});

test("beadDetail: resize handle on the left edge, lit on hover and drag; no slide while dragging", () => {
  const r = { saved: 500, drag: null, row: 1200, hover: false };
  let p = beadDetail({ t: T, issues: rich(), id: "x", color, r });
  assert.equal(p.s.w, 500);
  assert.equal(p.kids[0].s.w, 500);
  assert.equal(p.s.relative, true);
  const h = p.kids[p.kids.length - 1];
  assert.deepEqual([h.s.absolute, h.s.top, h.s.bottom, h.s.left, h.s.w, h.s.cursor_col_resize, h.s.bg], [true, 0, 0, 0, 8, true, undefined]);
  assert.deepEqual([h.kids[0].s.w, h.kids[0].s.left, h.kids[0].s.bg], [2, 3, T.input]);
  const cx = { notify() {} };
  h.s.on_mouse_down[1]({ position: { x: 700, y: 10 }, click_count: 1 }, cx);
  assert.deepEqual(r.drag, { x: 700, w: 500 });
  h.s.on_hover(true, cx);
  p = beadDetail({ t: T, issues: rich(), id: "x", color, r });
  const lit = p.kids[p.kids.length - 1];
  assert.deepEqual([lit.s.bg, lit.kids[0].s.bg], ["#b0e8bfbf", "#b0e8bfbf"]);
  assert.equal(p.s.transition, undefined);
});
