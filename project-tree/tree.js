// Pure grouping logic for the project tree: no herdr imports, so node can test it.
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// The machine of a herdr-core address ("vps/t1" -> "vps"); null for this Mac's ("t1"). Same rule as net-badge.
export const machineOf = (address) => (typeof address === "string" && address.includes("/") ? address.split("/")[0] : null);
export const keyOf = (machine, cwd) => JSON.stringify([machine ?? null, cwd]);

// git cache: key -> { group, name } (a repo), null (no repo / unknown).
// Only git's own "not a git repository" is remembered; other errors are retried.
export function createGitCache(exec) {
  const found = new Map();
  const unsure = new Set();
  const asking = new Map();
  async function look(machine, cwd) {
    const key = keyOf(machine, cwd);
    try {
      const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on: machine ?? undefined });
      if (r.code !== 0) {
        if (!/not a git repository/i.test(r.stderr ?? "")) unsure.add(key);
        else unsure.delete(key);
        found.set(key, null);
        return;
      }
      const common = r.stdout.trim();
      const name = common.endsWith("/.git") ? base(common.slice(0, -5)) : base(common).replace(/\.git$/, "");
      found.set(key, { group: JSON.stringify([machine ?? null, common]), name });
      unsure.delete(key);
    } catch {
      found.set(key, found.get(key) ?? null);
      unsure.add(key);
    }
  }
  return {
    get: (machine, cwd) => found.get(keyOf(machine, cwd)),
    // Places never asked about, or asked about with an answer worth retrying.
    due: (places) => places.filter(([m, c]) => { const k = keyOf(m, c); return !found.has(k) || unsure.has(k); }),
    // One look per place at a time.
    async ask(places) {
      await Promise.all(places.map(([m, c]) => {
        const k = keyOf(m, c);
        if (!asking.has(k)) asking.set(k, look(m, c).finally(() => asking.delete(k)));
        return asking.get(k);
      }));
    },
  };
}

// agents: agents(), ps: panes(), machineOf: agent -> machine name or null.
// Returns [{ key, name, repo, agents: [{ agent, cwd }] }], repos by name, folders last.
// added: [[machine, cwd]] from the plus button; each gets a group even with no agent ({ added } lets the view remove it).
export function groupAgents(agents, ps, cache, machineOf = () => null, added = []) {
  const make = (key, g, machine, cwd) => groups.set(key, { key, name: g ? g.name : base(cwd) || cwd, repo: Boolean(g), machine, agents: [] });
  const cwdOf = new Map(ps.map((p) => [p.pane, p.cwd]));
  const groups = new Map();
  for (const agent of agents) {
    const cwd = cwdOf.get(agent.pane);
    if (!cwd) continue;
    const machine = machineOf(agent) ?? null;
    const g = cache.get(machine, cwd);
    if (g === undefined) continue; // not looked at yet: appears after the probe
    const key = g ? g.group : JSON.stringify([machine, "dir", cwd]);
    if (!groups.has(key)) make(key, g, machine, cwd);
    groups.get(key).agents.push({ agent, cwd });
  }
  for (const [machine, cwd] of added) {
    const g = cache.get(machine, cwd);
    if (g === undefined) continue;
    const key = g ? g.group : JSON.stringify([machine, "dir", cwd]);
    if (!groups.has(key)) make(key, g, machine, cwd);
    groups.get(key).added = [machine, cwd];
  }
  return [...groups.values()].sort((a, b) => Number(b.repo) - Number(a.repo) || a.name.localeCompare(b.name));
}

// Terminal panes that are not agents (a shell, an editor), in the shape of an agent, so that they get rows too.
export function shellsOf(ps, agents) {
  const known = new Set(agents.map((a) => a.address));
  return ps.filter((p) => p.terminal && p.cwd && !known.has(p.terminal))
    .map((p) => ({ address: p.terminal, pane: p.pane, title: p.title || p.program?.name, status: null, shell: true }));
}

// Subagents of one agent: terminals whose parent is the agent address, recursive.
// Returns [{ term, depth, children }]; working first, then newest (highest seq).
// Cycles are cut by the `seen` set.
export function subagentTree(terms, address) {
  const kids = new Map();
  for (const t of terms) if (t.parent) kids.set(t.parent, [...(kids.get(t.parent) ?? []), t]);
  const order = (a, b) => (b.status === "working") - (a.status === "working") || (b.seq ?? 0) - (a.seq ?? 0);
  const seen = new Set([address]);
  const build = (parent, depth) => (kids.get(parent) ?? []).sort(order).filter((t) => !seen.has(t.address) && seen.add(t.address))
    .map((term) => ({ term, depth, children: build(term.address, depth + 1) }));
  return build(address, 1);
}

export const flatten = (nodes) => nodes.flatMap((n) => [n, ...flatten(n.children)]);

// Text of the add field -> [machine, cwd] or null. "/path" and "~/path" are local, "machine:/path" is remote.
// shortcut: a remote path must be absolute (no "~" there), expand it when a machine home lookup exists.
export function parsePlace(text, home) {
  const s = text.trim().replace(/(?<=.)\/+$/, "");
  const remote = /^([\w.-]+):(\/.*)$/.exec(s);
  if (remote) return [remote[1], remote[2]];
  if (s === "~" || s.startsWith("~/")) return [null, home + s.slice(1)];
  return s.startsWith("/") ? [null, s] : null;
}

// Repo header counts of agents (not subagents) by status.
export const countStatus = (group) => group.agents.reduce((c, { agent }) => ({ ...c, [agent.status ?? "shell"]: (c[agent.status ?? "shell"] ?? 0) + 1 }), {});

// Row colors (keys match ExampleApp PROJECT_COLORS) and collapsed groups live in shared("project-tree").
export const HUES = { red: "#ef4444", orange: "#f97316", yellow: "#eab308", green: "#22c55e", teal: "#14b8a6", blue: "#3b82f6", purple: "#a855f7", pink: "#ec4899" };
export const KEY = "project-tree";
// store = { get(key), set(key, value) }; each call re-reads, so two copies never overwrite each other.
export function treeState(store) {
  const read = () => store.get(KEY) ?? {};
  const patch = (field, fn) => store.set(KEY, { ...read(), [field]: fn(read()[field] ?? {}) });
  return {
    color: (group) => read().colors?.[group] ?? null,
    collapsed: (group) => Boolean(read().collapsed?.[group]),
    setColor: (group, name) => patch("colors", ({ [group]: _, ...rest }) => (name && HUES[name] ? { ...rest, [group]: name } : rest)),
    projects: () => Object.values(read().projects ?? {}),
    addProject: (machine, cwd) => patch("projects", (was) => ({ ...was, [keyOf(machine, cwd)]: [machine, cwd] })),
    removeProject: (machine, cwd) => patch("projects", ({ [keyOf(machine, cwd)]: _, ...rest }) => rest),
    toggle: (group) => patch("collapsed", ({ [group]: was, ...rest }) => (was ? rest : { ...rest, [group]: true })),
  };
}
