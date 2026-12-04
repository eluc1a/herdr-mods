import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { themes, theme, settings, watchFolder, run, shared, layout } from "herdr";
import { themesDir, layoutsDir, listJson, readTheme, writeTheme, readClaudeTheme, writeClaudeTheme, claudeSelected, trashTheme, isDark, activeName, switchTo, layoutPath, statePath, isLink, readJson } from "./io.js";
import { ColorPicker } from "./color-picker.js";
import { isCustom, copyName, nameError } from "./names.js";
import { GROUPS, PANELS, STATUS, fromColors, serialize, parseTheme, validHex, setColor, resetColor, applyMain, overrideCount, rows, claudeTheme, LOOK, lookValues, lookNumber, applyLookEdits, foldClicks } from "./model.js";

const swatch = (t, color) => div().w(14).h(14).flex_none().rounded(3).border(1).border_color(t.border).bg(color);

export default class ThemeEditor extends View {
  init(_props, cx) {
    this.files = []; this.layouts = []; this.note = ""; this.dark = false;
    this.mode = ""; this.typed = ""; this.busy = false;
    this.input = InputState.new({ placeholder: "theme-name" });
    this.input.on("change", (_e, cx) => { this.typed = this.input.value(); cx.notify(); });
    this.level = "main"; this.file = null; this.text = null; this.loaded = null; this.invalid = false;
    this.bad = {}; this.focused = null; this.confirm = null;
    this.pending = null; this.writing = false; this.again = false; this.inflight = null; this.fields = {};
    this.loadSeq = 0; this.writeSeq = 0; this.writeP = Promise.resolve();
    this.claudeP = Promise.resolve(); this.claudeOn = true; this.claudeFile = false; this.seen = null; this.reloading = false;
    // InputState.new needs a live host call, so all fields are made here, once.
    for (const { keys } of GROUPS) for (const k of keys) {
      const st = this.fields[k] = InputState.new({ placeholder: "#rrggbb" });
      st.on("change", (_e, cx) => { this.edit(cx, k, st.value()); if (this.picker.key === k) this.picker.sync(validHex(st.value(), true) ? st.value().slice(0, 7) : st.value()); });
      st.on("focus", () => { this.focused = k; });
      st.on("blur", (_e, cx) => { if (this.focused === k) this.focused = null; delete this.bad[k]; this.sync(); cx.notify(); });
    }
    // The terminal look fields (level "look"): layout root values, written with layout.set.
    this.lookFields = {}; this.lookEdits = {}; this.lookBad = {}; this.lookFocus = null; this.lookPending = null; this.lookP = Promise.resolve();
    for (const { key, hint } of LOOK) {
      const st = this.lookFields[key] = InputState.new({ placeholder: hint });
      st.on("change", (_e, cx) => this.editLook(cx, key, st.value()));
      st.on("focus", () => { this.lookFocus = key; });
      st.on("blur", () => { if (this.lookFocus === key) this.lookFocus = null; });
    }
    // The color popup writes into the field and calls edit(), like a typed value.
    this.picker = new ColorPicker(cx, {
      // #rrggbb without alpha; an empty field starts from the theme background.
      read: (k) => { const v = this.fields[k].value(); return validHex(v, true) ? v.slice(0, 7) : v.trim() === "" ? (this.palette().background ?? "").slice(0, 7) : v; },
      onOpen: () => {},
      // Applies the value at once: a set_value made by the script is not proven to fire "change" (probe: not synchronously).
      write: (k, hex, cx) => {
        const old = this.fields[k].value(), v = hex + ([...PANELS, ...STATUS].includes(k) && validHex(old, true) && old.length === 9 ? old.slice(7) : "");
        this.fields[k].set_value(v); this.edit(cx, k, v);
      },
    }, Object.keys(this.fields));
    this.reload(cx);
    cx.spawn(async (cx) => {
      try {
        for (;;) { await watchFolder(themesDir()); try { await this.reload(cx); } catch { /* one failed reload must not end the watch */ } }
      } catch { /* the folder watch ended: the list stays as it is */ }
    });
    // A theme switch made outside the panel (Herdr Settings, app.theme): flush the old theme's edit, then reload.
    cx.timer.every(2000, (cx) => {
      if (this.busy || this.writing || this.reloading) return;
      const s = settings(), dark = typeof s.dark === "boolean" ? s.dark : this.dark;
      if (activeName(dark) === this.seen) return;
      if (this.pending) { this.flushNow(cx); return; } // reload on the next tick, after the write
      cx.spawn(async (cx) => { try { await this.reload(cx); } catch { /* the next tick tries again */ } });
    });
  }

  async reload(cx, name) {
    this.reloading = true;
    try {
      this.files = await listJson(themesDir());
      this.layouts = await listJson(layoutsDir());
      this.dark = await isDark();
      this.seen = name ?? activeName(this.dark);
      this.claudeOn = await claudeSelected();
      if (!isCustom(activeName(this.dark), this.files, this.layouts)) this.mode = "";
      await this.load(cx, false, name);
      cx.notify();
    } finally { this.reloading = false; }
  }

  // Mirrors the Claude colors of the active theme into the Claude Code theme file. Writes nothing until a first Claude color exists.
  syncClaude(cx) {
    cx.spawn(async (cx) => {
      const job = async () => {
        try {
          if (this.invalid) return;
          // this.seen: the theme the last reload loaded (settings() can lag behind a switch).
          const light = themes().find((t) => t.name === (this.seen ?? activeName(this.dark)))?.light ?? !this.dark;
          const mirror = claudeTheme(this.file, light);
          this.claudeFile = (await readClaudeTheme()) !== null;
          if (this.claudeFile || Object.keys(mirror.overrides).length) { await writeClaudeTheme(serialize(mirror)); this.claudeFile = true; }
          this.claudeOn = await claudeSelected();
        } catch (e) { this.note = `Could not write the Claude Code theme: ${e?.message || e}`; }
        cx.notify();
      };
      this.claudeP = this.claudeP.then(job);
      await this.claudeP;
    });
  }

  // Colors for rows: theme() if it holds hex values, else the colors of the active entry of themes().
  palette() {
    const c = theme();
    const p = validHex(c.background, true) && validHex(c.accent, true) ? c : themes().find((th) => th.name === activeName(this.dark))?.colors ?? c;
    return { cursor: p.foreground, ...p };
  }

  // Reads the active custom file into this.file. A change that did not come from our own write
  // cancels the pending write and shows a note.
  // name: the theme a switch just made (settings() can lag behind it).
  async load(cx, force = false, forced) {
    const name = forced ?? activeName(this.dark), same = name === this.loaded;
    const seq = ++this.loadSeq, ws = this.writeSeq;
    const keep = () => { this.sync(); cx.notify(); }; // our own write: show the file values
    if (same && this.writing && !force) { keep(); return; }
    const custom = isCustom(name, this.files, this.layouts);
    let text = null;
    if (custom) { try { text = await readTheme(name); } catch { text = null; } }
    if (seq !== this.loadSeq) return; // a newer load took over
    // A write finished while we read: the text may be older than the write.
    if (same && !force && custom && (this.writing || ws !== this.writeSeq || text === this.text || text === this.inflight)) { keep(); return; }
    this.pending?.cancel(); this.pending = null; this.again = false;
    if (same && custom) this.note = "The file changed outside the editor. Reloaded.";
    if (!same) { this.confirm = null; this.bad = {}; }
    this.loaded = custom ? name : null; this.text = custom ? text : null;
    this.file = custom && text !== null ? parseTheme(text) : null;
    this.invalid = custom && this.file === null; // includes a missing or unreadable file
    this.sync();
    cx.notify();
    this.syncClaude(cx);
  }

  // Puts the file values into the fields. A focused field keeps what the user types.
  sync() {
    for (const r of rows(this.file, this.palette(), this.level)) {
      const st = this.fields[r.key];
      if (this.focused !== r.key && st.value() !== r.value) st.set_value(r.value);
    }
  }

  // Puts the layout root values into the look fields. A focused field keeps what the user types.
  syncLook() {
    const vals = lookValues(layout());
    for (const { key } of LOOK) {
      const st = this.lookFields[key];
      if (this.lookFocus !== key && !(key in this.lookEdits) && st.value() !== vals[key]) st.set_value(vals[key]);
    }
  }

  editLook(cx, key, text) {
    const n = lookNumber(key, text);
    if (n === null) { this.lookBad[key] = true; cx.notify(); return; }
    delete this.lookBad[key];
    if (text.trim() === lookValues(layout())[key] && !(key in this.lookEdits)) return; // the echo of syncLook
    this.setLook(cx, { [key]: n });
  }

  // Collects the edits for 300 ms, then writes them into the layout root in one layout.set.
  setLook(cx, edits) {
    Object.assign(this.lookEdits, edits);
    this.lookPending?.cancel();
    this.lookPending = cx.timer.after(300, (cx) => {
      this.lookPending = null;
      const batch = this.lookEdits; this.lookEdits = {};
      cx.spawn(async (cx) => {
        const job = async () => {
          try {
            const name = shared("layout"), path = layoutPath(name);
            if (typeof name !== "string") { this.note = "No layout is shown."; return; }
            if (await isLink(path)) { this.note = `layouts/${name}.json is a symlink, so the look is not set.`; return; }
            // shortcut: reads the file, so an edit made before Herdr wrote the last layout.set is lost, upgrade if fast edits drop values
            const tree = await readJson(path);
            if (!tree) { this.note = `layouts/${name}.json is missing or not valid.`; return; }
            const { tree: full, skipped } = foldClicks(tree, await readJson(statePath(name)));
            if (skipped.length) this.note = `Not set: layout.set would lose these clicks: ${skipped.join(", ")}.`;
            else { run("layout.set", { layout: applyLookEdits(full, batch) }); this.note = ""; }
          } catch (e) { this.note = `Could not set the look: ${e?.message || e}`; }
          cx.notify();
        };
        this.lookP = this.lookP.then(job);
        await this.lookP;
      });
    });
    cx.notify();
  }

  lookEditor(t, btn) {
    const blur = "window_blur" in this.lookEdits ? this.lookEdits.window_blur : layout()?.window_blur === true;
    const kids = LOOK.map(({ key, label }) => {
      const bad = this.lookBad[key];
      return h_flex().id("look-" + key).flex_none().items_center().gap(8)
        .child(div().w(132).flex_none().truncate().text_size(12).child(label))
        .child(Input.new(this.lookFields[key]).flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(6).border(1)
          .border_color(bad ? t.blocked : t.input).bg(t.background).text_size(14).text_color(t.foreground));
    });
    return v_flex().id("look-list").flex_1().min_h(0).overflow_y_scrollbar().gap(4)
      .child(h_flex().flex_none().items_center().gap(8)
        .child(div().w(132).flex_none().text_size(12).child("Window blur"))
        .child(btn("look-blur", blur ? "On" : "Off", (cx) => this.setLook(cx, { window_blur: !blur }))))
      .child(div().flex_none().text_size(12).text_color(t.dim).child("Blur shows behind colors with alpha: set canvas and chrome to #rrggbbaa in All colors."))
      .children(kids)
      .child(div().flex_none().text_size(12).text_color(t.dim).child("These values belong to the shown layout. An empty field uses the default."));
  }

  switch(cx, name, then) {
    switchTo(cx, name, async (cx, ok) => { await this.reload(cx, ok ? name : undefined); await then?.(cx, ok); });
  }

  edit(cx, key, value) {
    // The echo of a value that sync put in the field, or a retyped value that is already in the file.
    if (value.toLowerCase() === rows(this.file, this.palette(), "all").find((r) => r.key === key)?.value?.toLowerCase()) { delete this.bad[key]; cx.notify(); return; }
    if (this.busy || this.invalid || (this.loaded !== null && this.file === null)) return;
    if (!validHex(value, [...PANELS, ...STATUS].includes(key))) { this.bad[key] = true; cx.notify(); return; }
    delete this.bad[key];
    const name = activeName(this.dark);
    if (this.loaded !== null) { this.apply(cx, key, value); return; }
    this.busy = true; this.note = ""; cx.notify();
    this.createCopy(cx, name, (cx, copy) => { this.busy = false; if (copy) this.apply(cx, key, value); cx.notify(); });
  }

  apply(cx, key, value, force = false) {
    if (!this.file) return;
    if (this.level === "main") {
      const n = overrideCount(this.file);
      if (n > 0 && !force) { this.confirm = { key, value, n }; cx.notify(); return; }
      const cur = Object.fromEntries(rows(this.file, this.palette(), "main").map((r) => [r.key, r.value]));
      this.file = applyMain(this.file, { ...cur, [key]: value });
    } else this.file = setColor(this.file, key, value);
    this.sync(); this.schedule(cx); cx.notify();
  }

  reset(cx, key) {
    if (!this.file || this.busy) return;
    this.file = resetColor(this.file, key);
    this.focused = null; delete this.bad[key];
    this.sync(); this.schedule(cx); cx.notify();
  }

  schedule(cx) {
    this.pending?.cancel();
    this.pending = cx.timer.after(150, (cx) => { this.pending = null; this.flush(cx); });
  }

  // Writes a pending edit and waits until no write runs.
  async settle(cx) {
    this.flushNow(cx);
    while (this.writing) await this.writeP;
  }

  flushNow(cx) { if (this.pending) { this.pending.cancel(); this.pending = null; this.flush(cx); } }

  flush(cx) {
    if (!this.file || this.invalid) return;
    if (this.writing) { this.again = true; return; }
    let done; this.writeP = new Promise((r) => { done = r; });
    const name = this.loaded, text = serialize(this.file), expected = this.text;
    if (text === expected) return;
    this.writing = true; this.inflight = text;
    cx.spawn(async (cx) => {
      try {
        try {
          await writeTheme(name, text, expected);
          if (this.loaded === name) this.text = text;
          this.syncClaude(cx);
        } catch (e) {
          // A stale snapshot, or a failed write: drop the change and read the file again.
          this.again = false; this.writing = false; this.inflight = null;
          let disk = null; try { disk = await readTheme(name); } catch { /* the file is gone */ }
          if (disk !== null && disk !== this.text) await this.load(cx, true);
          else { this.note = `Could not save: ${e?.message || e}`; this.file = this.text === null ? null : parseTheme(this.text); this.sync(); }
          cx.notify();
        } finally { this.writing = false; this.inflight = null; this.writeSeq++; }
        if (this.again) { this.again = false; this.flush(cx); }
      } finally { done(); } // settle waiters never hang
    });
  }

  pick(name, cx) {
    if (this.busy) return;
    this.note = ""; this.mode = ""; this.flushNow(cx);
    this.switch(cx, name, async (cx, ok) => {
      const dark = this.dark;
      const found = themes().find((t) => t.name === name);
      if (!ok || !found) this.note = "Herdr did not load the new theme.";
      else if (found.light === dark) this.note = found.light ? "This is a light theme. Herdr shows it in light mode." : "This is a dark theme. Herdr shows it in dark mode.";
      cx.notify();
    });
  }

  taken() { return [...themes().map((th) => th.name), ...this.files]; }

  // Writes a copy of source, then switches to it. then(cx, name) gets null if the write failed.
  createCopy(cx, source, then) {
    cx.spawn(async (cx) => {
      let name = null;
      try {
        const taken = this.taken();
        const n = copyName(source, [...taken, ...this.layouts]);
        const text = this.files.includes(source) ? await readTheme(source)
          : serialize(fromColors(themes().find((th) => th.name === source).colors));
        await writeTheme(n, text, null);
        name = n;
      } catch (e) { this.note = `Could not create the copy: ${e?.message || e}`; }
      if (name) this.switch(cx, name, (cx, ok) => { if (!ok) this.note = "Herdr did not load the new theme."; then(cx, ok ? name : null); cx.notify(); });
      else { then(cx, null); cx.notify(); }
    });
  }

  newTheme(cx) {
    if (this.busy) return;
    this.busy = true; this.note = ""; this.mode = "";
    cx.notify();
    // The click cx is stale after an await: the rest runs on the cx of spawn.
    cx.spawn(async (cx) => {
      try { await this.settle(cx); } catch { /* the copy still starts */ }
      this.createCopy(cx, activeName(this.dark), (cx) => { this.busy = false; cx.notify(); });
    });
  }

  startRename(cx) {
    this.note = ""; this.mode = "rename";
    this.typed = activeName(this.dark); this.input.set_value(this.typed);
    cx.notify();
  }

  saveRename(cx) {
    if (this.busy) return;
    const old = activeName(this.dark), name = this.typed;
    if (!isCustom(old, this.files, this.layouts)) { this.mode = ""; cx.notify(); return; }
    if (nameError(name, this.taken(), this.layouts) !== null) return;
    this.busy = true; this.mode = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.settle(cx);
        await writeTheme(name, await readTheme(old), null);
      } catch (e) { this.note = `Could not rename ${old}: ${e?.message || e}`; this.busy = false; cx.notify(); return; }
      this.switch(cx, name, async (cx, ok) => {
        try {
          if (!ok) this.note = "Herdr did not load the new theme.";
          else { const err = await trashTheme(old); if (err) this.note = `Could not move ${old} to the Trash: ${err}`; }
        } finally { this.busy = false; cx.notify(); }
      });
    });
  }

  confirmDelete(cx) {
    if (this.busy) return;
    const name = activeName(this.dark);
    if (!isCustom(name, this.files, this.layouts)) { this.mode = ""; cx.notify(); return; }
    this.busy = true; this.mode = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.settle(cx);
        run("app.theme", { name: this.dark ? "graphite" : "paper" });
        const err = await trashTheme(name);
        this.note = err ? `Could not move ${name} to the Trash: ${err}` : "";
      } finally { await this.reload(cx); this.busy = false; cx.notify(); }
    });
  }

  // The other colors of the theme: the swatches of the color popup.
  swatchEntries() {
    const p = this.palette();
    return [{ background: { color: p.background }, badge: { color: p.accent } }, { background: { color: p.foreground }, badge: { color: p.selection } }];
  }

  colorRow(t, btn, r, editable) {
    const bad = this.bad[r.key];
    const box = swatch(t, validHex(r.value, true) ? r.value : t.surface);
    const input = Input.new(this.fields[r.key]).disabled(!editable).flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(6).border(1)
      .border_color(bad ? t.blocked : t.input).bg(t.background).text_size(14).text_color(editable ? t.foreground : t.dim);
    return v_flex().id("row-" + r.key).flex_none().gap(2)
      .child(h_flex().items_center().gap(8)
        .child(div().w(92).flex_none().truncate().text_size(12).child(r.label ?? r.key))
        .child(editable && !this.busy ? this.picker.field(r.key, t, box, input, this.swatchEntries()) : h_flex().flex_1().min_w(0).gap(8).items_center().child(box).child(input))
        .when(r.override, (el) => el.child(btn("reset-" + r.key, "Reset", (cx) => this.reset(cx, r.key)))))
      .when(bad, (el) => el.child(div().text_size(12).text_color(t.blocked).child(r.alpha ? "Use #rrggbb or #rrggbbaa." : "Use #rrggbb.")));
  }

  editor(t, btn, custom) {
    const editable = !custom || (this.file !== null && !this.invalid);
    const seg = (id, label, level) => div().id(id).h(28).px(12).flex().flex_none().items_center().rounded(6).border(1).border_color(t.border)
      .bg(this.level === level ? t.selected : t.raised).cursor_pointer()
      .on_click((_e, cx) => { this.level = level; this.confirm = null; this.picker.close(); this.sync(); this.syncLook(); cx.notify(); }).child(label);
    const c = this.confirm;
    if (this.level === "look") return v_flex().flex_1().min_h(0).gap(8)
      .child(h_flex().flex_none().gap(8).child(seg("level-main", "Main", "main")).child(seg("level-all", "All colors", "all")).child(seg("level-look", "Terminal", "look")))
      .child(this.lookEditor(t, btn));
    const kids = [];
    const hint = this.level === "all" && !this.claudeOn && (this.claudeFile || Object.keys(this.file?.colors ?? {}).some((k) => k.startsWith("claude_")));
    let last = null;
    for (const r of rows(this.file, this.palette(), this.level)) {
      if (r.group !== last) { last = r.group; kids.push(div().flex_none().h(24).flex().items_center().text_size(12).text_color(t.dim).child(r.group)); if (r.group === "Claude Code" && hint) kids.push(div().flex_none().text_size(12).text_color(t.dim).child("In Claude Code, run /theme and select Herdr.")); }
      kids.push(this.colorRow(t, btn, r, editable));
    }
    return v_flex().flex_1().min_h(0).gap(8)
      .child(h_flex().flex_none().gap(8).child(seg("level-main", "Main", "main")).child(seg("level-all", "All colors", "all")).child(seg("level-look", "Terminal", "look")))
      .when(this.invalid, (el) => el.child(div().flex_none().text_size(14).child("This theme file is not valid. Fix it or delete it.")))
      .when(!custom, (el) => el.child(div().flex_none().text_size(12).text_color(t.dim).child("A built-in theme is copied when you edit it.")))
      .when(c !== null, (el) => el.child(v_flex().flex_none().gap(4)
        .child(div().text_size(14).child(`Main colors replace ${c.n} color edits. Continue?`))
        .child(h_flex().gap(8)
          .child(btn("main-yes", "Continue", (cx) => { this.confirm = null; this.apply(cx, c.key, c.value, true); }))
          .child(btn("main-no", "Cancel", (cx) => { this.confirm = null; this.focused = null; this.sync(); cx.notify(); })))))
      .child(v_flex().id("color-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2).children(kids));
  }

  render(cx) {
    const t = theme(), active = activeName(this.dark);
    const rows = themes().map((th) => div().id("theme-" + th.name).h(32).px(8).flex().flex_none().items_center().gap(8).rounded(6)
      .border(1).border_color(t.border).bg(th.name === active ? t.selected : t.raised).cursor_pointer()
      .on_click((_e, cx) => this.pick(th.name, cx))
      .child(div().w(14).flex_none().child(th.name === active ? "✓" : ""))
      .child(div().flex_1().min_w(0).truncate().child(th.name))
      .child(swatch(t, th.colors.background))
      .child(swatch(t, th.colors.accent)));
    const saveRenameFn = (cx) => this.saveRename(cx);
    const custom = isCustom(active, this.files, this.layouts), idle = !this.busy;
    const mode = custom ? this.mode : "";
    const btn = (id, label, on, enabled = true) => div().id(id).h(28).px(12).flex().flex_none().items_center().rounded(6)
      .border(1).border_color(t.border).bg(t.raised).text_color(enabled ? t.foreground : t.dim)
      .when(enabled, (el) => el.cursor_pointer().on_click((_e, cx) => on(cx))).child(label);
    const err = mode === "rename" ? nameError(this.typed, this.taken(), this.layouts) : null;
    const extra = mode === "rename"
      ? v_flex().flex_none().gap(4)
        .child(Input.new(this.input).h(32).px(8).flex().items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_size(14).text_color(t.foreground))
        .child(div().min_h(16).text_size(12).text_color(t.dim).child(err ?? ""))
        .child(h_flex().gap(8).child(btn("rename-save", "Save", saveRenameFn, err === null && idle)).child(btn("rename-cancel", "Cancel", (cx) => { this.mode = ""; cx.notify(); })))
      : mode === "delete"
        ? v_flex().flex_none().gap(4)
          .child(div().text_size(14).child(`Delete ${active}? It goes to the Trash.`))
          .child(h_flex().gap(8).child(btn("delete-yes", "Delete", (cx) => this.confirmDelete(cx), idle)).child(btn("delete-cancel", "Cancel", (cx) => { this.mode = ""; cx.notify(); })))
        : null;
    return v_flex().id("theme-editor").size_full().min_h(0).p(12).gap(8).bg(t.chrome).text_color(t.foreground).text_size(14)
      .child(h_flex().flex_none().items_center().gap(8)
        .child(div().flex_1().child("Theme editor"))
        .child(div().id("close-theme").h(28).px(12).flex().items_center().rounded(6).border(1).border_color(t.border).bg(t.raised)
          .cursor_pointer().on_click(() => run("layout.hide", { id: "theme-panel" })).child("Close")))
      .child(v_flex().id("theme-list").flex_1().min_h(0).overflow_y_scrollbar().gap(4).children(rows))
      .child(h_flex().flex_none().gap(8)
        .child(btn("new-theme", "New", (cx) => this.newTheme(cx), idle))
        .child(btn("rename-theme", "Rename", (cx) => this.startRename(cx), custom && idle))
        .child(btn("delete-theme", "Delete", (cx) => { this.note = ""; this.mode = "delete"; cx.notify(); }, custom && idle)))
      .when(extra !== null, (el) => el.child(extra))
      .child(this.editor(t, btn, custom))
      .child(div().flex_none().min_h(20).text_size(12).text_color(t.dim).child(this.note));
  }
}
