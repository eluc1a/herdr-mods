// Agent board: every Claude Code session and every other Herdr agent, grouped by space. This file holds the state and the data;
// list-view.js draws it (list), diagram-view.js (diagram), bar.js (button bar), buttons.js (its actions, font panel), detail-view.js (row detail and click).
import { View } from "gpui-kit";
import { v_flex, InputState } from "gpui-base";
import { agents, panes, focused, fonts, run, theme, settings, setAgentOrder, shared, setShared, props, notify, openOverlay, closeOverlay, nextCommand, exec, watchFolder, home, appHome, readTextFile, writeTextFile } from "herdr";
import { designPx, fontOf, sizedFont, FONT_SCRIPT, parseFonts } from "./term-style.js";
import { hideDoneOf, hereOf, scopeData } from "./buttons-state.js";
import { cacheState, takeQuiet } from "./logic.js";
import { createBoardData, newSched, schedTrigger, schedDone, schedWake, refreshDue } from "./scan.js";
import { buildBoard } from "./view.js";
import { renderBoard } from "./list-view.js";
import { flashLeft } from "./term-lines.js";

const base = (p) => (p || "").split("/").filter(Boolean).pop() || "";
const VIEW_KEYS = ["mode", "motion", "hideDone", "hidePast", "scope"]; // the shared keys setView may write; agent-board.cleared and .past belong to scan.js
const msg = (e) => String(e?.message || e).slice(0, 120);

export default class AgentBoard extends View {
  init(_props, cx) {
    this.cx = cx;
    this.handle = cx.focus_handle();
    if (props()?.overlay) cx.timer.after(300, () => this.handle.focus());
    this.seen = {}; // address -> { seq, at }: when the seq last changed (memory only)
    this.open = []; // ids of the rows with an open detail (memory of this copy)
    this.width = 0; // the width of the panel in logical px (zoomed), from on_size_change; render turns it into design px
    this.notified = {};
    this.fontMenu = false; // the font list under the bar is open (memory of this copy)
    this.fonts = { list: null, error: null }; // the measured families, once per opening (FONT_SCRIPT, about 1 s off the UI thread)
    this.fontQuery = ""; // the text of the font search field; InputState.new needs a live host call, so it is made here, not in render
    this.fontInput = InputState.new({ placeholder: "search fonts" });
    this.fontInput.on("change", (_e, cx) => { this.fontQuery = this.fontInput.value(); cx.notify(); });
    this.data = createBoardData({ exec, readTextFile, home: home(), getShared: shared, setShared });
    this.sched = newSched();
    this.endAt = Date.now(); // when the last scan ended
    this.tickAt = Date.now(); // a copy that was replaced by a reload stops ticking: its watch loops then stay quiet
    this.watching = new Set(); // folders with a watch loop
    this.want = new Set(); // folders the loops should watch now
    this.log = []; // the last scan records, written only with the shared flag agent-board.debugScan
    this.problem = null; // the last error of a watch loop or the debug file
    this.sig = agents().filter((a) => a.app === "claude-code").map((a) => a.address).join(" "); // the first tick must not scan again
    this.poke();
    // The safety net and the clock: a scan is due without any file event, and a redraw only while a clock shows.
    cx.timer.every(1000, (cx) => this.tick(cx));
    // Key command "agent-board.overlay" opens the full board. Only the docked copy listens.
    if (!props()?.overlay) {
      cx.spawn(async () => { for (;;) { if ((await nextCommand()) === "overlay") this.openBoard(); } });
    }
  }

  // A trigger: a file event, the timer or a new terminal. The scheduler runs a scan now, or later, or marks it dirty.
  poke() { this.step(schedTrigger(this.sched, Date.now())); }

  step(r) {
    this.sched = r.s;
    if (r.wake != null) this.cx.timer.after(r.wake, () => this.step(schedWake(this.sched, Date.now())));
    if (r.run) this.runScan();
  }

  async runScan() {
    let more = false;
    try {
      const res = await this.data.scan(agents());
      more = res.stats.partial; // bytes are left: scan again at once (after the gap), not at the next timer
      this.syncWatches();
      if (res.changed) this.cx.notify();
      if (shared("agent-board.debugScan") === true) await this.writeLog(res);
    } catch (e) {
      this.problem = `scan: ${msg(e)}`;
      this.data.fail(e);
    } finally { // the scheduler must hear that the scan ended, whatever happened
      this.endAt = Date.now();
      this.step(schedDone(this.sched, Date.now()));
      if (more) this.poke();
    }
  }

  // One watch loop per folder. A loop that ends (folder missing, watch failed) is started again by the next scan.
  syncWatches() {
    this.want = new Set(this.data.folders());
    for (const f of this.want) {
      if (this.watching.has(f)) continue;
      this.watching.add(f);
      this.cx.spawn(() => this.watchLoop(f));
    }
  }

  async watchLoop(folder) {
    try {
      while (this.want.has(folder)) {
        await watchFolder(folder);
        if (Date.now() - this.tickAt < 5000) this.poke();
      }
    } catch (e) { this.problem = `watch ${base(folder)}: ${msg(e)}`; }
    finally { this.watching.delete(folder); }
  }

  // Debug: the last 20 scan records in appHome()/agent-board-scan.json (the overlay copy writes its own file).
  async writeLog(res) {
    this.log = [...this.log, { at: Date.now(), changed: res.changed, problem: this.problem, ...res.stats }].slice(-20);
    const file = `${appHome()}/agent-board-scan${props()?.overlay ? "-overlay" : ""}.json`;
    try { await writeTextFile(file, JSON.stringify(this.log), await readTextFile(file)); } catch (e) { this.problem = `scan log: ${msg(e)}`; }
  }

  // The font button: opens the list and measures the families once; a second press closes it.
  toggleFonts(cx = this.cx) {
    this.fontMenu = !this.fontMenu;
    if (this.fontMenu) {
      this.fonts = { list: null, error: null };
      this.fontInput.set_value(""); this.fontQuery = "";
      this.cx.timer.after(50, () => this.fontInput.focus()); // after the field is drawn, as the picker and help mods do
      this.cx.spawn(() => this.measureFonts());
    }
    cx.notify();
  }

  async measureFonts() {
    try {
      const r = await exec("/usr/bin/osascript", ["-l", "JavaScript", "-e", FONT_SCRIPT, ...fonts()]);
      if (r.code !== 0) throw new Error((r.stderr || "").trim() || `osascript exit ${r.code}`);
      this.fonts = { list: parseFonts(r.stdout), error: null };
    } catch (e) { this.fonts = { list: null, error: msg(e) }; }
    this.cx.notify();
  }

  // A pick: the shared key keeps it (Herdr saves shared values in ~/.config/herdr-app/shared.json) and both copies redraw.
  setFont(f, cx = this.cx) {
    setShared("agent-board.font", fontOf({ ...f, size: fontOf(shared("agent-board.font")).size })); // a new family keeps the size
    this.fontMenu = false;
    cx.notify();
  }

  // The size buttons of the font list: the same family and measured numbers, another size (term-style.js sizedFont).
  setFontSize(size, cx = this.cx) {
    setShared("agent-board.font", fontOf({ ...fontOf(shared("agent-board.font")), size }));
    cx.notify();
  }

  // The cache countdown of an agent card: the time of the last API call comes from the files, not from the Herdr seq.
  cacheOf(a, sessions, now) {
    const main = sessions[a.address]?.main;
    return cacheState(a, main?.lastApiAt ?? this.seen[a.address]?.at, now, main?.ttlMs);
  }

  tick(cx) {
    const now = Date.now();
    this.tickAt = now;
    const list = agents();
    const sig = list.filter((a) => a.app === "claude-code").map((a) => a.address).join(" ");
    if (sig !== this.sig) { this.sig = sig; this.poke(); } // a new terminal needs a link
    else if (refreshDue(now, this.endAt, this.data.busy())) this.poke(); // no file event came: look anyway
    // A clock needs a redraw, but only while a clock moves: a working agent, a running or idle row, a cache countdown.
    const sessions = this.data.view().sessions;
    const running = Object.values(sessions).some((s) => s.agents.some((r) => r.status === "running" || r.status === "idle"));
    const counting = list.some((a) => ["left", "soon"].includes(this.cacheOf(a, sessions, now).state));
    if (running || counting || list.some((a) => a.status === "working")) cx.notify();
    else if (shared("agent-board.scope") === "terminal" && hereOf(this.here, focused()?.terminal) !== this.here) cx.notify(); // the board follows the focus
  }

  // For the view lane's Clear button: marks every ended agent of the terminal (and its past sessions) as cleared.
  clearEnded(terminal) {
    this.data.clear(terminal);
    this.cx.notify();
  }

  // What the board shows: { sessions: { [terminal]: { main, agents: AgentRow[] } }, partial, error, scannedAt, stats }.
  model() { return this.data.view(); }

  openBoard() {
    openOverlay({ mod: "agent-board", kind: "window", key: "agent-board", keep: true, width: 420, height: 0.7 });
  }

  // The state of the view. mode, motion, hideDone, hidePast and scope are shared keys (both copies see them); open is memory of this copy.
  // The cleared ids are not here: Clear works in the data (clearEnded), and agent-board.cleared is the map of scan.js.
  viewState() {
    return {
      mode: shared("agent-board.mode") === "diagram" ? "diagram" : "list",
      motion: shared("agent-board.motion") !== false,
      hideDone: hideDoneOf(shared("agent-board.hideDone")),
      hidePast: shared("agent-board.hidePast") === true,
      scope: shared("agent-board.scope") === "terminal" ? "terminal" : "all",
      open: this.open,
    };
  }

  // patch = { mode?, motion?, hideDone?, hidePast?, open? }. A click handler passes its own cx; setShared redraws on its own.
  setView(patch, cx = this.cx) {
    for (const k of VIEW_KEYS) if (k in patch) setShared(`agent-board.${k}`, patch[k]);
    if (patch.open) { this.open = patch.open; cx.notify(); }
  }

  render() {
    const t = theme();
    const overlay = Boolean(props()?.overlay);
    const now = Date.now();
    const list = agents();
    const sessions = this.data.view().sessions;
    for (const a of list) {
      const s = this.seen[a.address];
      if (!s || s.seq !== a.seq || s.status !== a.status) this.seen[a.address] = { seq: a.seq, status: a.status, at: now };
    }
    const here = new Set(list.map((a) => a.address));
    for (const k of Object.keys(this.seen)) if (!here.has(k)) { delete this.seen[k]; delete this.notified[k]; }
    const where = new Map(panes().map((p) => [p.pane, p]));

    // Join by terminal: the Herdr names (space, tab, title, seq, folder, branch) and the model of the Claude Code files.
    // A working main row gets no seenAt: the time since the last Herdr change is not the turn time, so the row shows none.
    const at = (a) => this.seen[a.address].at;
    const put = (a) => ({ ...a, cwd: where.get(a.pane)?.cwd, branch: where.get(a.pane)?.branch });
    const claude = list.filter((a) => a.app === "claude-code");
    const data = {
      sessions: claude.map((a) => ({ agent: put(a), model: sessions[a.address] || null, seenAt: a.status === "working" ? null : at(a) })),
      others: list.filter((a) => a.app !== "claude-code").map((a) => ({ ...put(a), seenAt: at(a) })),
    };
    if (!overlay) {
      for (const a of list) {
        if (!takeQuiet(this.notified, a, at(a), now)) continue;
        notify({ title: "Agent quiet", body: `${a.app} in ${a.space_name} has been quiet for 3 min`, level: "warning",
          action: { name: "agent.focus", args: { terminal: a.address } } });
      }
    }

    const view = this.viewState();
    this.here = hereOf(this.here, focused()?.terminal);
    const all = buildBoard(data, view, now);
    const model = view.scope === "terminal" ? buildBoard(scopeData(data, this.here), view, now) : all;
    // A row flash ends FLASH_MS after it starts: redraw then, even when nothing else moves (the plugin animates, register.tsx:276).
    const left = view.motion ? flashLeft(model, now) : null;
    if (left != null && now + left !== this.flashDue) { this.flashDue = now + left; this.cx.timer.after(left + 10, () => this.cx.notify()); }
    setAgentOrder(all.spaces.flatMap((g) => [...g.sessions.map((b) => b.session.terminal), ...g.others.map((a) => a.address)]));
    const ctx = {
      t, now, view, motion: view.motion, overlay, width: designPx(this.width || 0, Number(settings()?.zoom) || 1),
      setView: (patch, cx) => this.setView(patch, cx),
      focus: (terminal) => run("agent.focus", { terminal }),
      openBoard: () => this.openBoard(),
      clearEnded: (terminal) => this.clearEnded(terminal),
      font: sizedFont(fontOf(shared("agent-board.font"))), fontMenu: this.fontMenu, fonts: this.fonts, fontInput: this.fontInput, fontQuery: this.fontQuery,
      toggleFonts: (cx) => this.toggleFonts(cx), setFont: (f, cx) => this.setFont(f, cx), setFontSize: (s, cx) => this.setFontSize(s, cx),
    };

    return v_flex().id("board").track_focus(this.handle)
      .on_key_down((e) => { if (overlay && e.key === "escape") closeOverlay(props().overlay); })
      .on_size_change((size, cx) => { if (Math.round(size.width) !== this.width) { this.width = Math.round(size.width); cx.notify(); } })
      .size_full().min_h(0).bg(t.surface).text_size(14)
      .child(renderBoard(model, ctx));
  }
}
