import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popup, VirtualListScrollHandle } from "gpui-base";
import { theme, run, props, closeOverlay, fonts, watchFolder, shared, setShared, panes, layout, settings, focused } from "herdr";
import {
  modDir, readConfig, writeConfig, detect, chooseImage, listBackgrounds, copyImage, layoutPath, statePath, isLink, readJson,
  terminalInfo, machineHost, hostIp, imageSize, drawPath, syncImage, gitCommonDir, drawCopy, fileSize,
} from "./io.js";
import { imageName, imagePath } from "./names.js";
import {
  parseConfig, serialize, entryFor, entryFromNet, validateEntry, describeMatch, BADGE, plan, foldClicks, applyLook,
  machineOf, sshHost, backdrop, hasRepoProfile, entryForPane, repoFromGit, repoFresh, repoRecord, matchKind, entryFromRepo, TERMINAL_LINE_HEIGHT, fontOptions, stepIndex,
  opacityFrom, withPreview, IMAGE_OPACITY,
} from "./model.js";
import { header } from "./header.js";
import { fontList } from "./font-picker.js";
import { ColorPicker } from "./color-picker.js";

const POLL_MS = 15000;
const PANE_POLL_MS = 10000; // a header asks herdr-core for its terminal (ssh target, rows, cols)
const HOST_TTL_MS = 5 * 60 * 1000;
const REPO_TTL_MS = 60000; // how long the repo name of a (machine, folder) pair stays valid
const PLACEHOLDERS = {
  name: "HOME", subnet: "192.168.0.12", vpn: "utun* or utun4", repo: "exampleapp", color: "#rrggbb (empty: none)", imageOpacity: "1",
  size: String(BADGE.size), font: "Geist", badgeColor: "#rrggbb (empty: theme text)", badgeOpacity: "1",
};
const FIELDS = Object.keys(PLACEHOLDERS);
const FONT_INPUT_ZONE = 40; // px above the font list that still count as the font input (a press there does not close the list)
const NOTE = "net-badge.note"; // why the look was not applied ("" when it was), for the editor
const DEFAULT = (layout) => `net-badge.pane.${layout}`; // the look recorded before the mod changed it
// The editor's draft, drawn by the pane headers before a save: { index, entry, image: { path, size } | null, at }.
const PREVIEW = "net-badge.preview";
const PREVIEW_BEAT_MS = 2000; // the editor renews the preview this often (model.js PREVIEW_TTL_MS drops an old one)
const OPACITY_SAVE_MS = 300;  // the terminal opacity field saves this long after the last key
// What the pane headers draw from: { entries, net, sizes: { <image path>: [w, h] } }, or null.
const STATE = "net-badge.state";

const num = (v, empty) => v.trim() === "" ? empty : Number.isFinite(+v) ? +v : v;

// Three roles. The floating copy on the tab block draws nothing: it detects this Mac's network,
// sets terminal_opacity and shares the profiles. Each pane header copy (props().pane) finds the
// machine of its pane (an ssh target, a herdr-core machine, else this Mac) and draws the header
// row, the background and the badge of its pane. The copy opened as an overlay is the editor.
export default class NetBadge extends View {
  init(_props, cx) {
    this.editor = Boolean(props()?.overlay);
    this.pane = this.editor ? null : props()?.pane ?? null;
    this.hovered = false;
    if (this.pane) {
      this.target = null; this.term = null; this.width = 0; this.seen = ""; this.polling = false; this.hosts = new Map();
      this.repo = null; this.repos = new Map(); // the repo name of this pane, and (machine|folder) -> { name, at }
      this.copies = new Map(); // image path -> true when its draw copy is ready
      this.pollPane(cx);
      cx.timer.every(PANE_POLL_MS, (cx) => this.pollPane(cx));
      return;
    }
    this.cfg = null; this.text = null; this.invalid = false; this.sizes = {};
    this.net = null; this.note = ""; this.lastKey = {}; this.applying = false;
    this.draft = null; this.index = -1; this.pickedSrc = null; this.confirm = -1; this.busy = false;
    this.fields = {};
    if (this.editor) {
      // InputState.new needs a live host call, so all fields are made here, once.
      for (const k of FIELDS) {
        const st = this.fields[k] = InputState.new({ placeholder: PLACEHOLDERS[k] });
        st.on("change", (_e, cx) => {
          if (!this.draft) return;
          this.readField(k, st.value());
          if (this.picker.key === k) this.picker.sync(st.value());
          if (k === "font" && this.fontOpen) this.filterFont(); // closed: set_value in fill fires change too, so do nothing
          this.publish();
          cx.notify();
        });
      }
      // The live preview: pv is the last valid draft that was shared, picked the image of the draft that is not saved yet.
      this.pv = null; this.picked = null;
      cx.timer.every(PREVIEW_BEAT_MS, () => { if (this.draft && this.pv) setShared(PREVIEW, { ...this.pv, at: Date.now() }); });
      // The terminal opacity of all panes (the list screen): it saves as you type.
      this.opFocus = false; this.opBad = false; this.opPending = null;
      this.opField = InputState.new({ placeholder: String(IMAGE_OPACITY) });
      this.opField.on("change", (_e, cx) => this.readOpacity(cx));
      this.opField.on("focus", () => { this.opFocus = true; });
      this.opField.on("blur", (_e, cx) => { this.opFocus = false; this.syncOpacity(); cx.notify(); });
      // The font picker: open while the font field has the focus. fontTyped null: the whole list shows.
      this.fontOpen = false; this.fontTyped = null; this.fontHi = -1; this.fontReveal = -1;
      this.fontScroll = VirtualListScrollHandle.new();
      this.fontFocus = cx.focus_handle();
      this.fields.font.on("focus", (_e, cx) => { this.openFont(); cx.notify(); });
      this.fields.font.on("submit", (_e, cx) => { this.enterFont(cx); cx.notify(); });
      this.picker = new ColorPicker(cx, {
        read: (k) => this.fields[k].value(), onOpen: () => { this.fontOpen = false; },
        write: (k, hex) => { this.fields[k].set_value(hex); this.readField(k, hex); this.publish(); },
      });
    }
    this.load(cx);
    this.refresh(cx);
    if (!this.editor) cx.timer.every(POLL_MS, (cx) => this.refresh(cx));
    // The editor saved, or someone edited .networks.json by hand: read it again.
    cx.spawn(async (cx) => {
      try {
        for (;;) { await watchFolder(modDir()); this.load(cx); if (!this.editor) this.refresh(cx); }
      } catch { /* the folder watch ended: the 15 s poll still runs */ }
    });
  }

  load(cx) { cx.spawn(async (cx) => { await this.loadNow(); cx.notify(); }); }

  async loadNow() {
    let text = null;
    try { text = await readConfig(); } catch { text = null; }
    this.text = text;
    this.cfg = parseConfig(text);
    this.invalid = this.cfg === null;
    if (this.editor) this.syncOpacity();
  }

  // Sets terminal_opacity of the shown layout for this Mac's entry, and puts back the pane frame
  // paint the layout had. layout.set runs only when the target look changes (plan), with the clicks folded in.
  async applyLook() {
    const name = shared("layout");
    if (this.applying || this.invalid || typeof name !== "string") return;
    this.applying = true;
    let note = "";
    try {
      const path = layoutPath(name);
      if (await isLink(path)) { note = `layouts/${name}.json is a symlink, so the look is not set.`; return; }
      const tree = await readJson(path);
      if (!tree) { note = `layouts/${name}.json is missing or not valid.`; return; }
      const saved = shared(DEFAULT(name)) ?? null;
      const p = plan(tree, entryFor(this.entries(), this.net), saved, this.lastKey[name] ?? null, hasRepoProfile(this.entries()), this.cfg?.terminal_opacity ?? null);
      if (p.call) {
        const { tree: full, skipped } = foldClicks(tree, await readJson(statePath(name)));
        if (skipped.length) note = `Not set: layout.set would lose these clicks: ${skipped.join(", ")}.`;
        else run("layout.set", { layout: applyLook(full, p.look) });
      }
      this.lastKey[name] = p.key; // also after a skip: one try per change, not one per poll
      if (JSON.stringify(p.saved) !== JSON.stringify(saved)) setShared(DEFAULT(name), p.saved);
    } catch (e) {
      note = `Could not set the look: ${e?.message || e}`;
    } finally {
      this.applying = false;
      if ((shared(NOTE) ?? "") !== note) setShared(NOTE, note);
    }
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      try { this.net = await detect(); } catch { this.net = null; }
      if (!this.editor) { await this.loadNow(); await this.share(); await this.applyLook(); }
      cx.notify();
    });
  }

  entries() { return this.cfg?.networks ?? []; }

  // The headers draw from this. Image sizes are read once per path (cover needs the aspect).
  async share() {
    if (this.invalid) { if (shared(STATE) != null) setShared(STATE, null); return; }
    for (const e of this.entries()) {
      const img = e.background.image;
      if (img && !this.sizes[img]) { const s = await imageSize(img); if (s) this.sizes[img] = s; }
    }
    const n = this.net;
    const next = { entries: this.entries(), net: n ? { ip: n.ip, iface: n.iface, ifaces: n.ifaces } : null, sizes: this.sizes };
    if (JSON.stringify(shared(STATE) ?? null) !== JSON.stringify(next)) setShared(STATE, next);
  }

  // ---- pane header ----

  async ipOf(host) {
    const c = this.hosts.get(host);
    if (c && Date.now() - c.at < HOST_TTL_MS) return c.ip;
    const ip = await hostIp(host);
    this.hosts.set(host, { ip, at: Date.now() });
    return ip;
  }

  // The machine this pane works in: the ssh target of its foreground program, else the
  // herdr-core machine of its terminal, else this Mac (target null). Also its repo name (git, once per folder).
  pollPane(cx) {
    if (this.polling) return;
    const p = panes().find((x) => x.pane === this.pane);
    if (!p?.terminal) { if (this.target || this.term) { this.target = null; this.term = null; cx.notify(); } return; }
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        const info = await terminalInfo(p.terminal);
        const machine = machineOf(p.terminal);
        const ssh = sshHost(info?.foreground?.argv);
        const host = ssh ?? (machine ? await machineHost(machine) ?? machine : null);
        this.term = info ? { rows: info.rows, cols: info.cols } : null;
        this.target = host ? { host, ip: await this.ipOf(host) } : null;
        cx.notify(); // the old-path state is set: draw it before the git call
        const moved = () => { const q = panes().find((x) => x.pane === this.pane); return q?.terminal !== p.terminal || q?.cwd !== p.cwd; };
        if (!info) { /* terminalInfo failed: keep this.repo, no git call */ }
        else if (ssh !== null || !p.cwd) this.repo = null; // an ssh pane's cwd is not the remote folder
        else {
          const key = `${machine ?? ""}|${p.cwd}`, c = this.repos.get(key), f = repoFresh(c, Date.now(), REPO_TTL_MS);
          if (f.fresh) this.repo = f.name;
          else {
            // A failed call keeps the old answer of the same key (null when none) and still stores the time: a retry comes after the TTL.
            const rec = repoRecord(c, repoFromGit(await gitCommonDir(p.cwd, machine)), Date.now());
            this.repos.set(key, rec);
            if (!moved()) this.repo = rec.name; // after a cd, the answer of the old folder is not for this pane
          }
        }
      } catch { /* keep the last answer */ } finally {
        this.polling = false; cx.notify();
        const q = panes().find((x) => x.pane === this.pane);
        if (q?.terminal && (q.terminal !== p.terminal || q.cwd !== p.cwd)) this.pollPane(cx); // a cd during the poll: poll again at once
      }
    });
  }

  headerView(t, cx) {
    const p = panes().find((x) => x.pane === this.pane);
    if (!p) return div();
    // A new program, title or folder (ssh started or ended, a cd): ask again now, not at the next poll.
    const seen = `${p.terminal}|${p.program?.name}|${p.title}|${p.cwd}`;
    if (seen !== this.seen) { this.seen = seen; this.pollPane(cx); }
    const raw = layout()?.terminal_padding ?? 0;
    const pad = Array.isArray(raw) ? [raw[0] ?? 0, raw[1] ?? raw[0] ?? 0] : [raw, raw];
    const st = shared(STATE) ?? null, saved = st?.entries ?? [], pv = shared(PREVIEW) ?? null;
    // While the editor's form is open, its draft replaces the saved profile (a live preview).
    const entries = withPreview(saved, pv, Date.now());
    const entry = !p.terminal ? null : entryForPane(entries, { repo: this.repo, target: this.target, net: st?.net ?? null });
    const img = entry?.background.image ?? null;
    // An image the editor picked and did not save yet: the editor made its draw copy, and the file is not in backgrounds/.
    const picked = entries !== saved && pv.image?.path === img ? pv.image : null;
    // Draw the image only once its copy exists: a path asked for before the file is there may stay blank.
    if (img && !picked && !this.copies.has(img)) {
      this.copies.set(img, false);
      cx.spawn(async (cx) => { this.copies.set(img, await syncImage(img)); cx.notify(); });
    }
    const look = entry ? { entry, src: img && (picked || this.copies.get(img)) ? drawPath(img) : null, size: img ? st?.sizes?.[img] ?? picked?.size ?? null : null } : null;
    // on_size_change reports logical px (with the app zoom); the mod's own sizes are design px.
    const zoom = Number(settings()?.zoom) || 1, width = this.width / zoom;
    const fs = Number(settings()?.font_size) || 0, cellH = fs * TERMINAL_LINE_HEIGHT * (Number(settings()?.terminal_line_height) || 1); // 0: unknown, backdrop falls back
    const bg = look?.entry.background;
    const geo = look ? backdrop(width, this.term?.rows, this.term?.cols, pad, cellH, look.size?.[0], look.size?.[1], bg.fit) : null;
    const onSize = (size, cx) => {
      if (size.width !== this.width) { this.width = size.width; this.pollPane(cx); cx.notify(); } // a resize: ask rows and cols now
    };
    return header(t, p, look, pad, width, geo, this.hovered, (h, cx) => { this.hovered = h; cx.notify(); }).on_size_change(onSize);
  }

  // ---- editor ----

  // Shares the draft, so the pane headers draw it before a save. A draft that is not valid
  // (a half-typed color) keeps the last valid one on the panes.
  publish() {
    const d = this.draft;
    if (!d) return;
    const entry = { ...d, name: d.name.trim() };
    if (validateEntry(entry, this.others()) === null) this.pv = { index: this.index, entry: JSON.parse(JSON.stringify(entry)), image: this.picked };
    if (this.pv) setShared(PREVIEW, { ...this.pv, at: Date.now() });
  }

  // The panes go back to the saved profiles (Cancel, Close).
  clearPreview() {
    this.pv = null; this.picked = null;
    if ((shared(PREVIEW) ?? null) !== null) setShared(PREVIEW, null);
  }

  // The terminal opacity field: a valid value that differs from the config saves after a short wait.
  readOpacity(cx) {
    const v = opacityFrom(this.opField.value());
    this.opBad = v === undefined;
    this.opPending?.cancel(); this.opPending = null;
    if (v !== undefined && !this.invalid && this.cfg && v !== this.cfg.terminal_opacity)
      this.opPending = cx.timer.after(OPACITY_SAVE_MS, (cx) => { this.opPending = null; this.saveOpacity(cx); });
    cx.notify();
  }

  saveOpacity(cx) {
    const v = opacityFrom(this.opField.value());
    if (v === undefined || this.invalid || !this.cfg || v === this.cfg.terminal_opacity) return;
    if (this.busy) { this.opPending = cx.timer.after(OPACITY_SAVE_MS, (cx) => { this.opPending = null; this.saveOpacity(cx); }); return; }
    this.write(cx, [...this.entries()], null, null, v);
  }

  // Shows the value of the config in the field, but not while you type in it.
  syncOpacity() {
    if (this.opFocus || this.opPending || !this.cfg) return;
    const v = this.cfg.terminal_opacity;
    if (opacityFrom(this.opField.value()) !== v) this.opField.set_value(v === null ? "" : String(v));
  }

  readField(k, v) {
    // A field of the other kind (set_value in fill fires change too) must not switch the kind.
    const d = this.draft, kind = matchKind(d), bg = d.background;
    if (k === "name") d.name = v;
    else if (k === "subnet") { if (kind === "ip") d.match = { subnet: v.trim() }; }
    else if (k === "vpn") { if (kind === "vpn") d.match = { vpn: v.trim() }; }
    else if (k === "repo") { if (kind === "repo") d.match = { repo: v.trim() }; }
    else if (k === "color") bg.color = v.trim() || null;
    else if (k === "imageOpacity") bg.image_opacity = num(v, 1);
    else if (k === "size") d.badge.size = num(v, BADGE.size);
    else if (k === "font") d.badge.font = v.trim();
    else if (k === "badgeColor") d.badge.color = v.trim();
    else if (k === "badgeOpacity") d.badge.opacity = num(v, 1);
  }

  fill() {
    const d = this.draft, bg = d.background;
    const vals = {
      name: d.name, subnet: d.match.subnet ?? "", vpn: d.match.vpn ?? "", repo: d.match.repo ?? "",
      color: bg.color ?? "", imageOpacity: String(bg.image_opacity),
      size: String(d.badge.size), font: d.badge.font, badgeColor: d.badge.color, badgeOpacity: String(d.badge.opacity),
    };
    for (const k of FIELDS) this.fields[k].set_value(vals[k]);
  }

  edit(cx, entry, index) {
    this.draft = JSON.parse(JSON.stringify(entry)); this.index = index; this.pickedSrc = null; this.note = ""; this.confirm = -1; this.fontOpen = false; this.picker.close();
    this.pv = null; this.picked = null;
    this.fill(); this.publish(); cx.notify();
  }

  addCurrent(cx) {
    this.busy = true; cx.notify();
    cx.spawn(async (cx) => {
      try { this.net = await detect(); } catch { this.net = null; }
      this.busy = false;
      this.edit(cx, entryFromNet(this.net), -1);
      if (!this.net?.gateway && !this.net?.iface) this.note = "No network found. Type the match by hand.";
      cx.notify();
    });
  }

  // A profile for the repo of the focused pane (the editor is a dialog: focused() still gives the pane under it).
  addRepo(cx) {
    this.busy = true; cx.notify();
    cx.spawn(async (cx) => {
      let name = null;
      try {
        const f = focused();
        // An ssh pane has no repo lookup: its cwd is not known to be the remote folder.
        const info = f?.terminal && f.cwd ? await terminalInfo(f.terminal) : null; // a failed terminalInfo: no repo found
        if (info && sshHost(info.foreground?.argv) === null)
          name = repoFromGit(await gitCommonDir(f.cwd, machineOf(f.terminal))).name;
      } catch { name = null; }
      this.busy = false;
      this.edit(cx, entryFromRepo(name ?? ""), -1);
      if (!name) this.note = "No repo found in the focused pane. Type the repo name.";
      cx.notify();
    });
  }

  // kind: "ip" | "vpn" | "repo". Each kind keeps the text of its own field.
  setKind(cx, kind) {
    const d = this.draft, f = this.fields;
    if (kind === "repo") {
      d.match = { repo: f.repo.value().trim() };
    } else if (kind === "vpn") {
      d.match = { vpn: f.vpn.value().trim() || "utun*" };
      if (!f.vpn.value()) f.vpn.set_value(d.match.vpn);
    } else d.match = { subnet: f.subnet.value().trim() };
    this.publish(); cx.notify();
  }

  pickImage(cx) {
    if (this.busy) return;
    this.busy = true; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const src = await chooseImage();
        if (!src || !this.draft) return;
        const name = imageName(src, await listBackgrounds());
        if (!name) { this.note = "Pick a PNG, JPEG, GIF, WebP, BMP or TIFF image."; return; }
        // The copy happens on Save, so a cancelled edit leaves no file behind.
        this.pickedSrc = src;
        const path = imagePath(name);
        // The preview draws the picked file from its draw copy (data/net-badge, not the repo).
        const size = await fileSize(src), drawn = await drawCopy(src, path);
        if (!this.draft) return;
        this.draft.background.image = path;
        this.picked = drawn ? { path, size } : null;
        this.note = "";
        this.publish();
      } finally { this.busy = false; cx.notify(); }
    });
  }

  others() { return this.entries().filter((_e, i) => i !== this.index); }

  save(cx) {
    const d = this.draft;
    if (!d || this.busy || this.invalid) return;
    d.name = d.name.trim();
    const err = validateEntry(d, this.others());
    if (err) { this.note = err; cx.notify(); return; }
    const list = [...this.entries()];
    if (this.index < 0) list.push(d); else list[this.index] = d;
    this.write(cx, list, async () => {
      if (this.pickedSrc && d.background.image) {
        const e = await copyImage(this.pickedSrc, d.background.image.split("/").pop());
        if (e) return `Could not copy the image: ${e}`;
      }
      return null;
      // The preview is not cleared here: it shows the saved look until the floating copy shares the new
      // config, then it gets old (no renewal without a draft).
    }, () => { this.fontOpen = false; this.picker.close(); this.draft = null; this.pickedSrc = null; });
  }

  remove(cx, i) {
    if (this.busy || this.invalid) return;
    this.confirm = -1;
    this.write(cx, this.entries().filter((_e, j) => j !== i), null, null);
  }

  // before: an async step that runs first (null, or an error text that stops the write).
  // opacity: the terminal opacity of all panes (the config's value stays when it is not given).
  write(cx, list, before, after, opacity = this.cfg?.terminal_opacity ?? null) {
    this.busy = true; this.note = ""; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const err = before ? await before() : null;
        if (err) { this.note = err; return; }
        const next = { version: 1, terminal_opacity: opacity, networks: list }, text = serialize(next);
        await writeConfig(text, this.text);
        this.text = text; this.cfg = next;
        this.syncOpacity();
        after?.();
      } catch (e) {
        this.note = `Could not save: ${e?.message || e}. The file changed outside the editor. Reloaded.`;
        this.load(cx);
      } finally { this.busy = false; cx.notify(); }
    });
  }

  close() { this.clearPreview(); closeOverlay(props().overlay); }

  // ---- font picker ----

  // The rows: the default, the fonts in use by other profiles, then all fonts (fonts() is a host call).
  fontRows() { return fontOptions(fonts(), this.others().map((e) => e.badge.font), this.fontTyped); }

  // The highlighted row: the one that is the field's text, else none.
  fontMark(rows) { return rows.findIndex((r) => r.value === this.fields.font.value().trim()); }

  revealFont() { if (this.fontHi >= 0) this.fontReveal = this.fontHi; }

  openFont() {
    if (!this.draft || this.fontOpen) return;
    this.fontOpen = true; this.fontTyped = null; this.picker.close();
    this.fontHi = this.fontMark(this.fontRows()); this.revealFont();
  }

  // The first change while the picker is open starts the filter: the whole list shrinks to the text.
  filterFont() {
    this.fontTyped = this.fields.font.value();
    this.fontHi = this.fontMark(this.fontRows()); this.revealFont();
  }

  // Closing keeps the text in the field and in badge.font.
  closeFont() { this.fontOpen = false; }

  pickFont(cx, row) {
    this.closeFont(); // first: set_value fires change, which must not filter now
    this.fields.font.set_value(row.value);
    this.readField("font", row.value);
    this.publish();
    cx.notify();
  }

  enterFont(cx) {
    if (!this.fontOpen) return;
    const row = this.fontRows()[this.fontHi];
    if (row) this.pickFont(cx, row); else this.closeFont();
  }

  stepFont(delta) {
    this.fontHi = stepIndex(this.fontHi, delta, this.fontRows().length);
    this.revealFont();
  }

  fontKey(e, cx) {
    const k = e.keystroke;
    if (!this.fontOpen) { if (k === "down") { this.openFont(); cx.notify(); } return; } // Down reopens a closed list
    if (k === "down" || k === "up") this.stepFont(k === "down" ? 1 : -1);
    else if (k === "enter") this.enterFont(cx);
    else if (k === "escape") { this.closeFont(); cx.stop_propagation(); } // keep Esc from closing the whole editor
    else return;
    cx.notify();
  }

  // A press outside the list closes it, except on the font input just above it (its own focus opens the list).
  fontOutside(e, cx) {
    const y = e.local_position?.y;
    if (y !== undefined && y < 0 && y > -FONT_INPUT_ZONE) return;
    this.closeFont(); cx.notify();
  }

  fontField(t, input) {
    const content = !this.fontOpen ? null : fontList(t, this.fontRows(), this.fontHi, this.fontScroll,
      (row, cx) => this.pickFont(cx, row), (e, cx) => this.fontOutside(e, cx));
    if (content && this.fontReveal >= 0) { this.fontScroll.scroll_to_item(this.fontReveal, "center"); this.fontReveal = -1; }
    return div().id("font-field").w_full().track_focus(this.fontFocus).on_key_down((e, cx) => this.fontKey(e, cx))
      .on_mouse_down("left", (_e, cx) => { this.openFont(); cx.notify(); }) // a click reopens a list that Escape or a pick closed
      .child(Popup.new("font-popup", input("font")).anchor("bottom_left").w_full().when(content !== null, (el) => el.content(content)));
  }

  // ---- render ----

  form(t, btn, seg, input) {
    const d = this.draft, kind = matchKind(d), bg = d.background, b = d.badge;
    const label = (s) => div().flex_none().text_size(12).text_color(t.dim).child(s);
    // A heading with a rule: shows where the background fields end and the badge fields start.
    const section = (s) => h_flex().flex_none().items_center().gap(8).mt(10)
      .child(div().flex_none().text_size(13).font_semibold().text_color(t.foreground).child(s))
      .child(div().flex_1().h(1).bg(t.border));
    const swatch = (c) => div().w(20).h(20).flex_none().rounded(4).border(1).border_color(t.border).bg(/^#[0-9a-fA-F]{6}$/.test(c ?? "") ? c : t.surface);
    const pair = (a, la, bb, lb) => h_flex().gap(8)
      .child(v_flex().flex_1().gap(4).child(label(la)).child(a))
      .child(v_flex().flex_1().gap(4).child(label(lb)).child(bb));
    const err = validateEntry({ ...d, name: d.name.trim() }, this.others());
    return v_flex().flex_none().gap(6)
      .child(label("Match"))
      .child(h_flex().gap(8)
        .child(seg("kind-ip", "Machine or network", kind === "ip", (cx) => this.setKind(cx, "ip")))
        .child(seg("kind-vpn", "VPN interface", kind === "vpn", (cx) => this.setKind(cx, "vpn")))
        .child(seg("kind-repo", "Repo", kind === "repo", (cx) => this.setKind(cx, "repo"))))
      .when(kind === "ip", (el) => el.child(input("subnet")).child(div().text_size(12).text_color(t.dim)
        .child("An IP matches that machine: this Mac, an ssh target, or a herdr-core machine. A CIDR (192.168.0.0/24) matches every machine in it.")))
      .when(kind === "vpn", (el) => el.child(input("vpn")))
      .when(kind === "repo", (el) => el.child(input("repo")).child(div().text_size(12).text_color(t.dim)
        .child("A pane in this repo, or in a worktree of it, uses this profile before the profile of its machine.")))
      .child(section("Background"))
      .child(label("Background color (empty: none)"))
      .child(this.picker.field("color", t, swatch(bg.color), input("color"), this.others()))
      .child(label("Background image (over the color)"))
      .child(h_flex().gap(8).items_center()
        .child(btn("pick-image", "Choose image…", (cx) => this.pickImage(cx), !this.busy))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(bg.image ? bg.image.split("/").pop() : "No image"))
        .when(Boolean(bg.image), (el) => el.child(btn("clear-image", "Remove", (cx) => { bg.image = null; this.pickedSrc = null; this.picked = null; this.publish(); cx.notify(); })))
        .child(seg("fit-cover", "Cover", bg.fit === "cover", (cx) => { bg.fit = "cover"; this.publish(); cx.notify(); }))
        .child(seg("fit-contain", "Contain", bg.fit === "contain", (cx) => { bg.fit = "contain"; this.publish(); cx.notify(); })))
      .child(label("Image opacity (0–1)")).child(input("imageOpacity"))
      .child(section("Badge"))
      .child(label("Badge text")).child(input("name"))
      .child(pair(input("size"), "Badge size (px)", input("badgeOpacity"), "Badge opacity (0–1)"))
      .child(label("Badge color (empty: the theme text color)"))
      .child(this.picker.field("badgeColor", t, swatch(b.color || t.foreground), input("badgeColor"), this.others()))
      .child(label("Badge font (empty: the UI font)"))
      .child(this.fontField(t, input))
      .child(div().min_h(16).text_size(12).text_color(t.blocked).child(err ?? ""))
      .child(h_flex().gap(8)
        .child(btn("save", "Save", (cx) => this.save(cx), err === null && !this.busy && !this.invalid))
        .child(btn("cancel", "Cancel", (cx) => { this.fontOpen = false; this.picker.close(); this.draft = null; this.pickedSrc = null; this.note = ""; this.clearPreview(); cx.notify(); })));
  }

  editorView(t) {
    const btn = (id, label, on, enabled = true) => div().id(id).h(28).px(12).flex().flex_none().items_center().rounded(6)
      .border(1).border_color(t.border).bg(t.raised).text_color(enabled ? t.foreground : t.dim)
      .when(enabled, (el) => el.cursor_pointer().on_click((_e, cx) => on(cx))).child(label);
    const seg = (id, label, on, click) => div().id(id).h(28).px(10).flex().flex_none().items_center().rounded(6).border(1).border_color(t.border)
      .bg(on ? t.selected : t.raised).cursor_pointer().on_click((_e, cx) => click(cx)).child(label);
    const input = (k) => {
      return Input.new(this.fields[k]).flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(6).border(1)
        .border_color(t.input).bg(t.background).text_size(14).text_color(t.foreground);
    };
    const n = this.net, cur = entryFor(this.entries(), n);
    const now = !n || (!n.gateway && !n.iface) ? "No network found."
      : `${n.iface ?? "?"}: ${(n.ip ? `IP ${n.ip}${n.subnet ? ` (network ${n.subnet})` : ""}` : "") || "no IPv4 address"}${n.ifaces.some((i) => i.startsWith("utun")) ? ` (VPN ${n.ifaces.filter((i) => i.startsWith("utun")).join(" ")})` : ""}`;
    const rows = this.entries().map((e, i) => v_flex().id(`net-${i}`).flex_none().gap(4).p(8).rounded(6).border(1).border_color(t.border)
      .bg(e === cur ? t.selected : t.raised)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_none().text_size(Math.min(e.badge.size, 20)).font_semibold().text_color(e.badge.color || t.accent).when(Boolean(e.badge.font), (el) => el.font_family(e.badge.font)).child(e.name))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(describeMatch(e.match)))
        .child(btn(`edit-${i}`, "Edit", (cx) => this.edit(cx, e, i), !this.busy && !this.invalid))
        .child(btn(`delete-${i}`, "Delete", (cx) => { this.confirm = i; cx.notify(); }, !this.busy && !this.invalid)))
      .when(this.confirm === i, (el) => el.child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(12).child(`Delete ${e.name}?`))
        .child(btn(`delete-yes-${i}`, "Delete", (cx) => this.remove(cx, i)))
        .child(btn(`delete-no-${i}`, "Cancel", (cx) => { this.confirm = -1; cx.notify(); })))));
    // One terminal opacity for all panes (Herdr has one value per layout), so the field is here and not in a profile.
    const opacityRow = h_flex().flex_none().items_center().gap(8)
      .child(div().flex_none().child("Terminal opacity"))
      .child(Input.new(this.opField).w(72).flex_none().h(28).px(8).flex().items_center().rounded(6).border(1)
        .border_color(this.opBad ? t.blocked : t.input).bg(t.background).text_size(14).text_color(t.foreground))
      .child(div().flex_1().min_w(0).text_size(12).text_color(this.opBad ? t.blocked : t.dim)
        .child(this.opBad ? "Type a number from 0 to 1." : `0 to 1, for all panes. A lower value shows more of the backgrounds. Empty: ${IMAGE_OPACITY} when a profile has a background.`));
    return v_flex().id("net-badge-editor").size_full().min_h(0).p(12).gap(8).bg(t.chrome).text_color(t.foreground).text_size(14)
      // Escape closes the editor: the panes go back to the saved profiles at once (a popup that is open takes Escape first).
      .on_key_down((e) => { if (e.keystroke === "escape" && (shared(PREVIEW) ?? null) !== null) setShared(PREVIEW, null); })
      .child(h_flex().flex_none().items_center().gap(8)
        .child(div().flex_1().child("Profiles"))
        .child(btn("close", "Close", () => this.close())))
      .child(div().flex_none().text_size(12).text_color(t.dim).child(`This Mac: ${now}. Its profile: ${cur ? cur.name : "none"}. A pane that works in another machine (ssh, herdr-core) uses that machine's profile. A pane in a repo that has a repo profile uses that profile first.`))
      .when(this.invalid, (el) => el.child(div().flex_none().text_size(14).text_color(t.blocked).child("The file .networks.json is not valid. Fix it by hand.")))
      .when(Boolean(shared(NOTE)), (el) => el.child(div().flex_none().text_size(12).text_color(t.blocked).child(shared(NOTE))))
      .when(this.draft !== null, (el) => el.child(v_flex().id("form").flex_1().min_h(0).overflow_y_scrollbar().child(this.form(t, btn, seg, input))))
      .when(this.draft === null, (el) => el
        .child(opacityRow)
        .child(v_flex().id("net-list").flex_1().min_h(0).overflow_y_scrollbar().gap(4)
          .children(rows.length ? rows : [div().text_size(12).text_color(t.dim).child("No profiles yet. Add this Mac or a repo.")]))
        .child(h_flex().flex_none().gap(8)
          .child(btn("add-current", "Add this Mac", (cx) => this.addCurrent(cx), !this.busy && !this.invalid))
          .child(btn("add-repo", "Add repo of the focused pane", (cx) => this.addRepo(cx), !this.busy && !this.invalid))
          .child(btn("add-empty", "Add", (cx) => this.edit(cx, entryFromNet(null), -1), !this.busy && !this.invalid))))
      .child(div().flex_none().min_h(16).text_size(12).text_color(t.dim).child(this.note));
  }

  render(cx) {
    const t = theme();
    return this.editor ? this.editorView(t) : this.pane ? this.headerView(t, cx) : div();
  }
}
