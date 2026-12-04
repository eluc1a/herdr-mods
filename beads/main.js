import { View, div, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, theme } from "herdr";
import { STATES, arrowHead, counts, deriveStates, focusView, layoutBoard, layoutKey, nextFocus, shownIssues, wheelZoomFactor } from "./model.js";
import { MONO, SANS, beadDetail, loadWidth, resizeMove, resizeUp } from "./detail.js";

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
const LABEL = { in_progress: "In progress", ready: "Ready", blocked: "Blocked", deferred: "Deferred", closed: "Closed" };

export default class Beads extends View {
  init(_props, cx) {
    // state: loading | none | missing | error | ready
    this.state = "loading"; this.issues = []; this.focus = null; this.showClosed = false; this.selected = null; this.root = null; this.error = ""; this.request = 0;
    // layout: the last ELK result; zoom: the old board's view scale k; vp: the board's size in px (on_size_change).
    this.layout = null; this.layoutError = ""; this.laying = false; this.zoom = 1; this.centerX = false; this.started = false; this.vp = null;
    this.timer = null; this.timerMs = 0;
    // The detail panel's width (SidePanel's resize handle): saved in this mod's localStorage, as the old pane widths.
    this.store = typeof localStorage === "undefined" ? null : localStorage;
    this.resize = { saved: loadWidth(this.store), drag: null, row: 0, hover: false };
    this.refresh(cx);
  }

  watch(root, on, cx) {
    if (on || this.watched === root) return;
    this.watched = root;
    cx.spawn(async (cx) => {
      try {
        while (this.watched === root) {
          await watchFolder(root + "/.beads");
          // bd list itself rewrites .beads/embeddeddolt, so each fetch echoes one event: skip it.
          if (this.echo) { this.echo = false; continue; }
          if (this.watched === root) this.fetch(cx);
        }
      } catch { this.watched = null; }
    });
  }

  refresh(cx) {
    const { cwd, on } = location(), context = key();
    this.context = context;
    if (!cwd) { this.state = "none"; this.root = null; cx.notify(); return; }
    const request = ++this.request;
    this.state = "loading";
    cx.timer.after(5000, (cx) => {
      if (request === this.request && this.state === "loading") { this.state = "error"; this.error = "timed out after 5 s"; cx.notify(); }
    });
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        const root = top.code === 0 ? top.stdout.trim() : cwd;
        if (request !== this.request) return;
        if (root !== this.root) this.started = false; // a new project gets the old board's start view again
        this.root = root; this.on = on;
        const meta = await exec("test", ["-f", ".beads/metadata.json"], { cwd: root, on });
        if (request !== this.request) return;
        if (meta.code !== 0) { this.state = "none"; this.issues = []; return; }
        // Fallback for Dolt writes the folder watch misses; remote machines have no watch, so poll fast.
        const ms = on ? 5000 : 30000;
        if (this.timerMs !== ms) {
          this.timer?.cancel();
          this.timerMs = ms;
          this.timer = cx.timer.every(ms, (cx) => this.fetch(cx));
        }
        this.watch(root, on, cx);
        this.busy = true;
        try { await this.load(request); } finally { this.busy = false; this.echo = !on; }
      } catch (e) {
        if (request === this.request) { this.state = "error"; this.error = String(e); }
      } finally { cx.notify(); }
    });
    cx.notify();
  }

  // Refetch for the current root without the loading flash.
  fetch(cx) {
    // No new request id and no overlap: a fetch must not discard the load in flight (it made the panel stay on Loading).
    if (!this.root || this.state === "none" || this.busy) return;
    const request = this.request;
    this.busy = true;
    cx.spawn(async (cx) => {
      try { await this.load(request); }
      catch (e) { if (request === this.request) { this.state = "error"; this.error = String(e); } }
      finally { this.busy = false; this.echo = !this.on; cx.notify(); }
    });
  }

  async load(request) {
    let r;
    try { r = await exec("bd", ["list", "--all", "--limit", "0", "--json"], { cwd: this.root, on: this.on }); }
    catch (e) { if (request === this.request) this.state = "missing"; return; }
    if (request !== this.request) return;
    if (r.code !== 0) {
      const msg = (r.stderr || r.stdout).trim();
      if (/not found|no such file/i.test(msg) || r.code === 127) { this.state = "missing"; return; }
      throw new Error(msg || `bd exited with ${r.code}`);
    }
    this.issues = JSON.parse(r.stdout);
    this.state = "ready"; this.error = "";
  }

  // The selected bead shows its text in a panel right of the board. As BeadsBoard.svelte:161-164, a click only selects;
  // the panel's X closes it.
  select(id, cx) { this.selected = id; cx.notify(); }
  // The old board's zoom range is 0.1 to 3 (BeadsBoard.svelte pinch); the bordered buttons and Cmd + scroll change it.
  setZoom(z, cx) { this.zoom = Math.min(3, Math.max(0.1, z)); cx.notify(); }
  toggleClosed(cx) { this.showClosed = !this.showClosed; cx.notify(); }
  legend(state, cx) { this.focus = nextFocus(this.focus, state); cx.notify(); }

  // ELK runs once per bd data change or Closed toggle, never per frame, in Node through exec (model.js layoutBoard).
  // The board keeps the previous layout until the new one is in. As on the old board, a change of only titles,
  // text or status (same layoutKey) keeps the boxes where they are.
  relayout(cx) {
    if (this.laying || (this.laidIssues === this.issues && this.laidClosed === this.showClosed)) return;
    this.laidIssues = this.issues; this.laidClosed = this.showClosed;
    const issues = this.issues, shown = shownIssues(issues, this.showClosed), k = `${this.showClosed} ${layoutKey(shown)}`;
    // The graph draws from the data its layout came from, so boxes and bead text never mismatch (old board: one block).
    const data = { byId: new Map(issues.map((i) => [i.id, i])), states: deriveStates(issues) };
    if (k === this.layout?.key) { Object.assign(this.layout, data); return; }
    this.laying = true;
    cx.spawn(async (cx) => {
      try {
        const { boxes, edges } = await layoutBoard(shown, exec);
        const all = [...boxes.values()], epics = new Set(all.filter((b) => b.epic).map((b) => b.id));
        const x = Math.min(...all.map((b) => b.x)), y = Math.min(...all.map((b) => b.y));
        const bounds = { x, y, w: Math.max(...all.map((b) => b.x + b.w)) - x, h: Math.max(...all.map((b) => b.y + b.h)) - y };
        const parentOf = new Map(shown.flatMap((i) => (i.parent && epics.has(i.parent) ? [[i.id, i.parent]] : [])));
        this.layout = { key: k, boxes, edges, bounds, parentOf, ...data };
        this.layoutError = "";
        this.startView();
      } catch (e) { this.layoutError = String(e?.message || e); }
      finally { this.laying = false; cx.notify(); }
    });
  }

  // The old board's startView, once per project: the graph is far wider than tall, so fit the height (scale 0.8 to 1)
  // and start at the left edge. Its vertical centering of the visible part is not copied: no scroll offset API.
  startView() {
    const b = this.layout?.bounds;
    if (this.started || !this.layout?.boxes.size || !this.vp) return;
    this.started = true; this.centerX = false;
    this.zoom = Math.max(0.8, Math.min(1, (this.vp.height - 40) / b.h));
  }
  // The old board's fit(): the whole graph in view, at most 1.2, centered.
  fit(cx) {
    const b = this.layout.bounds;
    this.zoom = Math.min(1.2, (this.vp.width - 40) / b.w, (this.vp.height - 40) / b.h); this.centerX = true; cx.notify();
  }
  onSize(size, cx) {
    if (size.width === this.vp?.width && size.height === this.vp?.height) return;
    this.vp = size; this.startView(); cx.notify();
  }

  // Board colors per state; blocked and deferred differ by color, as on the ExampleApp board.
  color(t, state) { return { in_progress: t.working, ready: t.done, blocked: t.blocked, deferred: t.idle, closed: t.dim }[state] || t.dim; }

  // The old board's edges (BeadsBoard.svelte .edge): ELK polylines and the arrowhead marker, all scaled by k.
  // One stroke path per group and one fill path for its arrowheads (fill --color-text-muted in every group).
  edges(t, v, list, color, width, alpha) {
    list = list.filter((e) => e.pts.length > 1);
    if (!list.length) return [];
    // Path px ignore the app zoom, so place points as % of the canvas (the painted bounds).
    const px = ([x, y]) => [`${(v.X(x) / v.cw) * 100}%`, `${(v.Y(y) / v.ch) * 100}%`];
    const line = PathBuilder.stroke(width * v.k), head = PathBuilder.fill();
    for (const e of list) {
      e.pts.forEach((p, i) => (i ? line.line_to(...px(p)) : line.move_to(...px(p))));
      head.add_polygon(arrowHead(e.pts, width).map(px), true);
    }
    const layer = (p, c) => window.paint_path(p.build(), Background.solid(c).opacity(alpha)).absolute().top(0).left(0).size_full();
    return [layer(line, color), layer(head, t.dim)];
  }

  // The old board's node (BeadsBoard.svelte .node): the ELK box, a 5 px stripe, then id line and title at (14, 6).
  node(t, L, r, v, dim) {
    const k = v.k, i = L.byId.get(r.id), s = L.states.get(r.id), c = this.color(t, s), sel = this.selected === r.id, bw = (sel ? 2.4 : 1.2) * k;
    return div().id(`bead-${r.id}`).absolute().left(v.X(r.x)).top(v.Y(r.y)).w(r.w * k).h(r.h * k).rounded(7 * k).overflow_hidden().cursor_pointer()
      .border_x(bw).border_y(bw).border_color(sel ? t.foreground : c).bg(t.surface)
      .when(!sel, (e) => e.hover((h) => h.border_x(2 * k).border_y(2 * k)))
      .when(dim, (e) => e.opacity(0.45))
      .on_click((_e, cx) => this.select(r.id, cx))
      // fill: color-mix(in srgb, state color 13%, --color-surface)
      .child(div().absolute().top(0).left(0).size_full().bg(c).opacity(0.13))
      .child(div().absolute().left(k).top(k).w(5 * k).h((r.h - 2) * k).rounded(2 * k).bg(c))
      .child(v_flex().absolute().left(14 * k).top(6 * k).w((r.w - 22) * k).h((r.h - 10) * k).overflow_hidden()
        .child(h_flex().gap(8 * k).justify_between().text_size(12 * k).line_height(1.35).whitespace_nowrap()
          .child(div().min_w(0).truncate().font_family(MONO).text_color(t.dim).child(`${r.id} · ${i?.issue_type} · P${i?.priority}`))
          .child(div().flex_none().font_semibold().text_color(t.muted).child(LABEL[s] ?? s ?? "")))
        // Title: --text-sm, line-height 1.35, 3 lines (no line clamp API: cut at 3 lines, no ellipsis).
        .child(div().h(3 * 13 * 1.35 * k).overflow_hidden().text_size(13 * k).line_height(1.35)
          .text_color(s === "closed" ? t.muted : t.foreground).child(i?.title ?? "")));
  }

  // The old board's epic (BeadsBoard.svelte .epic): the ELK compound box, a state dot and "id  title" clipped.
  epic(t, L, r, v, dim) {
    const k = v.k, sel = this.selected === r.id, bw = (sel ? 2 : 1.2) * k, title = L.byId.get(r.id)?.title ?? "";
    const n = Math.max(12, Math.floor((r.w - 50) / 7)), clip = title.length > n ? title.slice(0, n - 1) + "…" : title;
    return div().absolute().left(v.X(r.x)).top(v.Y(r.y)).w(r.w * k).h(r.h * k).rounded(10 * k)
      .border_x(bw).border_y(bw).border_color(sel ? t.foreground : t.input).bg(t.surface).when(dim, (e) => e.opacity(0.45))
      .child(div().absolute().left(11 * k).top(12 * k).w(10 * k).h(10 * k).rounded(5 * k).bg(this.color(t, L.states.get(r.id))))
      // SVG text at (28, 21) is the baseline; a 12 px line box puts it about 10 px below the top.
      .child(div().id(`epic-${r.id}`).absolute().left(28 * k).top(11 * k).text_size(12 * k).line_height(1).whitespace_nowrap()
        .font_semibold().text_color(t.muted).cursor_pointer().hover((h) => h.text_color(t.foreground))
        .on_click((_e, cx) => this.select(r.id, cx)).child(`${r.id}  ${clip}`));
  }

  // The old board's <g transform="translate scale(k)">: every box, line, stroke and text size times k.
  canvas(t, L) {
    const k = this.zoom, b = L.bounds, W = this.vp?.width ?? 0, H = this.vp?.height ?? 0;
    const ox = this.centerX ? Math.max(20, (W - b.w * k) / 2) : 20, oy = Math.max(20, (H - b.h * k) / 2);
    const v = { k, X: (x) => ox + (x - b.x) * k, Y: (y) => oy + (y - b.y) * k, cw: ox + b.w * k + 20, ch: oy + b.h * k + 20 };
    // Focus and selection as BeadsBoard.svelte: dim, or hide in filter mode; a selection dims all but it and its neighbors.
    const sel = this.selected && L.boxes.has(this.selected) ? this.selected : null;
    const fv = focusView(L.states, L.edges, this.focus, L.parentOf), filtering = this.focus?.mode === "filter";
    const dimNode = (id) => !sel && !!fv.nodes && !fv.nodes.has(id), dimEdge = (id) => !sel && !!fv.edges && !fv.edges.has(id);
    const hi = (e) => sel === e.src || sel === e.tgt;
    const near = new Set(L.edges.filter(hi).flatMap((e) => [e.src, e.tgt]));
    const boxes = [...L.boxes.values()].filter((r) => !(filtering && dimNode(r.id)));
    const edges = L.edges.filter((e) => !(filtering && dimEdge(e.id)));
    const faded = (e) => !hi(e) && (!!sel || dimEdge(e.id));
    return div().relative().flex_none().w(v.cw).h(v.ch)
      .children(boxes.filter((r) => r.epic).map((r) => this.epic(t, L, r, v, dimNode(r.id))))
      .children(this.edges(t, v, edges.filter(faded), t.dim, 1.3, 0.25))
      .children(this.edges(t, v, edges.filter((e) => !hi(e) && !faded(e)), t.dim, 1.3, 1))
      .children(this.edges(t, v, edges.filter(hi), t.foreground, 2.2, 1))
      .children(boxes.filter((r) => !r.epic).map((r) => this.node(t, L, r, v, sel ? r.id !== sel && !near.has(r.id) : dimNode(r.id))));
  }

  board(t, cx) {
    this.relayout(cx);
    if (this.countsFor !== this.issues) { this.countsFor = this.issues; this.counts = counts(this.issues); }
    const L = this.layout, f = this.focus, c = this.counts, z = this.zoom;
    // Button.svelte size sm: --text-sm 13, --weight-medium, gap --space-1, padding --space-2, --radius-sm.
    const btn = (id, active, disabled) => h_flex().id(id).h(26).px(8).gap(4).items_center().rounded(6).border_1().text_size(13).font_medium()
      .border_color(active ? t.foreground : t.border).bg(t.raised).when(disabled, (e) => e.opacity(0.5)).when(!disabled, (e) => e.cursor_pointer());
    const zoomBtn = (id, label, ok, onClick) => btn(id, false, !ok).when(ok, (e) => e.on_click((_e, cx) => onClick(cx))).child(label);
    const status = this.layoutError ? `Layout failed: ${this.layoutError.split("\n")[0]}`
      : f ? `${f.mode === "highlight" ? "Highlighting" : "Filtering"} ${LABEL[f.status]}` : this.laying && L ? "Laying out" : "";
    const legend = h_flex().flex_none().flex_wrap().gap(6).px(12).py(8).items_center().border_b_1().border_color(t.border)
      .children(STATES.map((s) => {
        // Closed is an on/off toggle that adds closed nodes; the other items cycle highlight, filter, reset.
        const closed = s === "closed", off = !c[s] && !(closed ? this.showClosed : f?.status === s);
        return btn(`legend-${s}`, closed ? this.showClosed : f?.status === s, off)
          .when(!off, (e) => e.on_click((_e, cx) => closed ? this.toggleClosed(cx) : this.legend(s, cx)))
          // StatusDot (8 px dot, --text-xs word in --color-text-secondary), then the count in --color-text-muted.
          .child(div().w(8).h(8).rounded(4).flex_none().bg(this.color(t, s)))
          .child(div().text_size(12).text_color(t.muted).child(LABEL[s]))
          .child(div().text_color(t.dim).child(String(c[s] || 0)));
      }))
      .child(div().flex_1().text_size(12).truncate().text_color(this.layoutError ? t.ansi1 : t.dim)
        .when(!!f && !this.layoutError, (e) => e.font_semibold()).child(status)) // .muted.mode: --text-xs semibold
      .child(zoomBtn("zoom-out", "Zoom out", !!L && z > 0.1, (cx) => this.setZoom(z / 1.25, cx)))
      .child(zoomBtn("zoom-in", "Zoom in", !!L && z < 3, (cx) => this.setZoom(z * 1.25, cx)))
      .child(zoomBtn("zoom-fit", "Fit", !!L?.boxes.size && !!this.vp, (cx) => this.fit(cx)))
      .when(!!f, (e) => e.child(btn("reset", false, false).on_click((_e, cx) => { this.focus = null; cx.notify(); }).child("Reset")));
    const sel = this.selected;
    const text = (s, color) => div().px(12).py(6).text_color(color || t.dim).child(s);
    const area = !L ? v_flex().flex_1().child(text(this.layoutError ? `Layout failed: ${this.layoutError}` : "Laying out", this.layoutError && t.ansi1))
        .when(!!this.layoutError, (e) => e.child(btn("relayout", false, false).mx(12).on_click((_e, cx) => { this.laidIssues = null; this.layoutError = ""; cx.notify(); }).child("Retry")))
      : !L.boxes.size ? div().flex_1().px(12).py(6).text_color(t.dim).child(this.showClosed ? "No beads" : "No open beads")
      : div().id("beads-board").flex_1().min_w(0).h_full().overflow_scroll().bg(t.canvas)
        // Cmd + wheel zooms and stops the canvas scroll. A plain wheel is not touched.
        .on_scroll_wheel((e, cx) => { if (e.modifiers.platform) { cx.stop_propagation(); this.setZoom(this.zoom * wheelZoomFactor(e.delta, e.delta_lines), cx); } })
        .on_size_change((size, cx) => this.onSize(size, cx)).child(this.canvas(t, L));
    const detail = beadDetail({ t, issues: this.issues, id: sel, color: (s) => this.color(t, s),
      onSelect: (id, cx) => { this.selected = id; cx.notify(); }, onClose: (cx) => { this.selected = null; cx.notify(); },
      r: this.resize, store: this.store });
    // A panel drag follows the pointer anywhere in the mod (no pointer capture API: leaving the mod ends the drag).
    const r = this.resize, end = (cx) => resizeUp(r, this.store) && cx.notify();
    return v_flex().id("beads-body").flex_1().min_h(0)
      .on_mouse_move((e, cx) => resizeMove(r, e.position.x) && cx.notify())
      .on_mouse_up("left", (_e, cx) => end(cx))
      .on_hover((h, cx) => !h && end(cx))
      .child(legend)
      .child(h_flex().id("beads-row").flex_1().min_h(0)
        .on_size_change((size, cx) => { if (size.width !== r.row) { r.row = size.width; cx.notify(); } })
        .child(area)
        .child(detail));
  }

  render(cx) {
    if (key() !== this.context) this.refresh(cx);
    const t = theme();
    const text = (s, color) => div().px(12).py(6).text_color(color || t.dim).child(s);
    let body;
    if (this.state === "loading") body = text("Loading");
    else if (this.state === "none") body = text(`No beads in this project${this.root ? ": " + this.root : ""}`);
    else if (this.state === "missing") body = text("bd is not installed. Install it from github.com/steveyegge/beads, then reopen this panel.");
    else if (this.state === "error") body = v_flex().child(text(`bd failed: ${this.error}`, t.ansi1)).child(
      div().id("retry").mx(12).h(28).px(12).flex().items_center().rounded(6).border_1().border_color(t.border).bg(t.raised).cursor_pointer()
        .on_click((_e, cx) => this.refresh(cx)).child("Retry"));
    else body = this.board(t, cx);
    // The old board's text: --font-sans (-apple-system) at --text-sm; the id lines set --font-mono.
    return v_flex().id("beads").size_full().min_h(0).bg(t.background).text_color(t.foreground).font_family(SANS).text_size(13).child(body);
  }
}
