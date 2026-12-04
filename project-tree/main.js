// Project tree: agents grouped by git repo (worktrees share a group), a folder
// group for a cwd outside git. Click an agent to focus it.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, agents, panes, terminals, run, exec, theme, setAgentOrder, shared, setShared, nextCommand, home, pickFolder } from "herdr";
import { createGitCache, groupAgents, subagentTree, flatten, countStatus, shellsOf, treeState, parsePlace, machineOf, HUES } from "./tree.js";

const cache = createGitCache(exec);
const state = treeState({ get: shared, set: setShared });
const SIDEBAR = "spaces-stack"; // stack in layouts/main-tree.json: child "spaces" or "tree"

export default class ProjectTree extends View {
  init(_props, cx) {
    // project-tree.toggle (a key in keys.json) flips the sidebar slot between spaces and this tree.
    // Only the 0 px "tree-toggle" copy listens: the tree copy does not start while spaces shows.
    if (props()?.toggler) return void cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) !== "toggle") continue;
        const to = shared("project-tree.sidebar") === "tree" ? "spaces" : "tree";
        run("layout.select", { stack: SIDEBAR, child: to });
        setShared("project-tree.sidebar", to);
      }
    });
    // The plus button: a field for "/path", "~/path" or "machine:/path". InputState.new needs a live host call, so it is made here.
    this.adding = false;
    this.input = InputState.new({ placeholder: "/path or machine:/path" });
    this.input.on("change", (_e, cx) => cx.notify());
    this.input.on("submit", (_e, cx) => this.add(cx));
    cx.timer.every(500, (cx) => this.probe(cx));
  }

  add(cx) {
    const place = parsePlace(this.input.value(), home());
    if (!place) return;
    state.addProject(...place);
    this.adding = false;
    cx.notify();
  }

  // git runs here, never in render(): look at places not yet answered, then redraw.
  probe(cx) {
    // Every terminal pane, not only agents: a plain shell on this Mac must show too.
    const places = [...panes().filter((p) => p.terminal && p.cwd).map((p) => [machineOf(p.terminal), p.cwd]), ...state.projects()];
    const due = cache.due(places);
    if (!due.length || this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      await cache.ask(due);
      this.busy = false;
      cx.notify();
    });
  }

  render() {
    if (props()?.toggler) return div();
    const t = theme();
    const live = agents(), ps = panes();
    const groups = groupAgents([...live, ...shellsOf(ps, live)], ps, cache, (a) => machineOf(a.address), state.projects());
    const terms = terminals();
    const subs = new Map(groups.flatMap((g) => g.agents.map(({ agent: a }) => [a.address, subagentTree(terms, a.address)])));
    setAgentOrder(groups.flatMap((g) => g.agents.filter(({ agent: a }) => !a.shell).flatMap(({ agent: a }) => [a.address, ...flatten(subs.get(a.address)).map((n) => n.term.address)])));
    const row = (addr, depth, label, status, shell) => h_flex().id(`agent-${addr}`).h(28).pl(22 + 16 * depth).pr(8).gap(8).items_center().rounded(8)
      .hover((s) => s.bg(t.hover)).on_click(() => run(shell ? "pane.focus" : "agent.focus", { terminal: addr }))
      .child(div().text_color(t[status] ?? t.dim).child(status === "working" ? "●" : "·"))
      .child(div().truncate().text_color(shell ? t.dim : t.foreground).child(label))
      .child(div().text_size(11.5).text_color(t[status] ?? t.dim).child(status ?? ""));
    const count = (g) => Object.entries(countStatus(g)).map(([k, n]) => `${n} ${k}`).join(", ");
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(h_flex().h(31).pl(16).pr(8).gap(8).items_center().text_size(11.5).text_color(t.dim).child("Project tree")
        .child(div().id("add-project").size(18).flex().items_center().justify_center().rounded(6).text_size(14).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => {
            this.adding = !this.adding;
            if (this.adding) { this.input.set_value(""); cx.timer.after(50, () => this.input.focus()); } // after the field is drawn
            cx.notify();
          }).child(this.adding ? "×" : "+")))
      .when(this.adding, (el) => el.child(v_flex().flex_none().px(8).pb(8).gap(4)
        .child(div().id("pick-folder").h(26).px(8).flex().items_center().rounded(6).border(1).border_color(t.border).text_color(t.foreground).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => cx.spawn(async (cx) => {
            const folder = await pickFolder({ prompt: "Add" });
            if (folder) { state.addProject(null, folder); this.adding = false; }
            cx.notify();
          })).child("Choose a folder on this Mac…"))
        .child(Input.new(this.input).h(28).px(8).flex().items_center().rounded(6).border(1).border_color(t.input).bg(t.background).text_color(t.foreground))
        .child(div().text_size(11.5).text_color(t.dim).child(!this.input.value().trim() || parsePlace(this.input.value(), home()) ? "Or type a path and press Enter" : "Use /path, ~/path or machine:/path"))))
      .child(v_flex().flex_1().min_h(0).px(8).pb(14).overflow_y_scrollbar().mode("always").children(
        groups.map((g) => {
          const hue = HUES[state.color(g.key)], shut = state.collapsed(g.key);
          return v_flex().child(h_flex().id(`group-${g.key}`).h(26).px(8).gap(8).items_center().rounded(8)
            .when(hue, (el) => el.bg(hue + "29"))
            .on_click(() => { state.toggle(g.key); })
            .on_mouse_down("right", () => { this.picking = this.picking === g.key ? null : g.key; })
            .child(div().text_color(t.dim).child(shut ? "▸" : "▾"))
            .child(div().text_color(t.foreground).font_bold().child(g.name))
            .child(div().text_size(11.5).text_color(t.dim).child([g.machine, count(g)].filter(Boolean).join(" · "))))
            .when(this.picking === g.key, (el) => el.child(h_flex().h(26).px(8).gap(6).items_center()
              .child(div().text_size(11.5).text_color(t.dim).child("Row color"))
              .children([...Object.entries(HUES).map(([name, c]) => div().id(`hue-${name}`).size(14).rounded(7).bg(c)
                .on_click(() => { state.setColor(g.key, name); this.picking = null; })),
                div().id("hue-none").text_size(11.5).text_color(t.dim).on_click(() => { state.setColor(g.key, null); this.picking = null; }).child("None"),
                ...(g.added ? [div().id("remove-project").pl(8).text_size(11.5).text_color(t.dim).on_click((_e, cx) => { state.removeProject(...g.added); this.picking = null; cx.notify(); }).child("Remove")] : [])])))
            .when(!shut && g.added && !g.agents.length, (el) => el.child(h_flex().id(`open-${g.key}`).h(28).pl(22).pr(8).items_center().rounded(8)
              .text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover))
              // machine "": this computer. Without it Herdr uses the machine of the focused space.
              .on_click(() => run("space.new", { folder: g.added[1], machine: g.added[0] ?? "" })).child("+ Open a terminal here")))
            .when(!shut, (el) => el.children(g.agents.flatMap(({ agent: a }) => [row(a.address, 0, a.title || a.app || a.address, a.status, a.shell),
              ...flatten(subs.get(a.address)).map(({ term: x, depth }) => row(x.address, depth, x.name || x.title || x.address, x.status))])));
        }),
      ));
  }
}
