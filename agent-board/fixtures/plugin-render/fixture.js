// One board in two shapes: the plugin's own input (agent list + stat records) and the data lane raw form of the Herdr mod.
// The render test (list-view.test.js) feeds the second to the mod and compares with golden.json, which harness.js wrote
// by running the plugin's own ui.render handler (register.tsx:446) on the first. Run harness.js again to rebuild golden.json.
export const NOW = 10_000_000;
const COLD = 5 * 60_000;
const HOUR = 60 * 60_000;
const call = (label, at, end, isError) => ({ id: `c${at}`, label, at, end, ...(isError ? { isError } : {}) });

// Plugin shape. Keys of `stats` are in start order: the plugin sorts by them.
export const plugin = {
  model: "claude-opus-5-5",
  main: { at: NOW, ms: 584_000, start: NOW - 700_000, isDone: true, tools: 0, fails: 0, last: [], tokens: 0, cached: 0, flashAt: NOW - 999 },
  list: [
    { id: "a5", description: "Lane 8: wait for the owner", type: "general-purpose", status: "idle" },
    { id: "a3", description: "Lane 7: review the diff", type: "general-purpose", status: "completed" },
    { id: "a4", description: "fix the flaky test", type: "general-purpose", status: "failed" },
    { id: "a1", description: "Lane 5: ss-3in.40 Beads graph uses ELK exactly like the old board", type: "general-purpose", status: "running" },
    { id: "a1a", description: "Lane 5: QuickJS timing method", type: "Explore", parentId: "a1", status: "running" },
    { id: "a1b", description: "Lane 5: gpui-kit bounds and zoom grep and a very long title that does not fit the card", type: "Explore", parentId: "a1", status: "running" },
    { id: "a2", description: "Lane 6: ss-3in.41 Beads detail panel copies the old detail exactly", type: "general-purpose", status: "running" },
  ],
  stats: {
    a5: { model: "claude-sonnet-5-5", tools: 1, fails: 0, tool: "Read: x.js", last: [call("Read: x.js", NOW - 400_000, NOW - 390_000)], at: NOW - COLD + 50_000, isDone: true, tokens: 100, cached: 0, ms: 70_000, start: NOW - 120_000 },
    a3: { model: "claude-sonnet-5-5", tools: 7, fails: 0, last: [], at: NOW - 60_000, isDone: true, tokens: 100, cached: 0, ms: 12_000, start: NOW - 90_000, end: "answer", report: 30 },
    a4: { model: "claude-sonnet-5-5", tools: 2, fails: 2, last: [], flashAt: NOW - 300, at: NOW - 30_000, isDone: true, tokens: 100, cached: 0, ms: 5000, start: NOW - 50_000, end: "error" },
    a1: { model: "claude-opus-5-5", tools: 4, fails: 0, tool: "Bash: Read the old BeadsBoard Svelte component", last: [call("Bash: Read the old BeadsBoard Svelte component", NOW - 8000, NOW - 5000)], at: NOW - 5000, isDone: false, tokens: 41000, cached: 120000, ms: 0, since: NOW - 31_000, start: NOW - 31_000 },
    a1a: { model: "claude-haiku-5-5", isStar: true, route: "jev haiku at 0.93", tools: 2, fails: 0, flashAt: NOW - 100, tool: "Bash: Find timing harness commands and measured results in the mod", last: [call("Bash: Find timing harness commands and measured results in the mod", NOW - 3000, NOW - 0)], at: NOW, isDone: false, tokens: 900, cached: 0, ms: 0, since: NOW - 17_000, start: NOW - 17_000 },
    a1b: { model: "claude-haiku-5-5", isStar: true, tools: 1, fails: 0, tool: "Bash: Read scroll handle, size-change, and bounds type definitions", last: [call("Bash: Read scroll handle, size-change, and bounds type definitions", NOW - 4000, NOW - 2000)], at: NOW - 2000, isDone: false, tokens: 10, cached: 0, ms: 0, since: NOW - 12_000, start: NOW - 12_000, isToMain: true },
    a2: { model: "claude-opus-5-5", tools: 3, fails: 1, flashAt: NOW - 1000, tool: "Bash: Show bead, recent commits, mod files", last: [call("Read: a.js", NOW - 20_000, NOW - 19_000, true), call("Bash: Show bead, recent commits, mod files", NOW - 10_000, NOW - 6000)], at: NOW - 6000, isDone: false, tokens: 5200, cached: 88000, ms: 0, since: NOW - 9000, start: NOW - 9000, branch: "feat-x", report: 140 },
  },
};
// Each scenario is one render: the pane width in cells, the plugin view state, and the clock after NOW.
export const scenarios = [
  { name: "wide", cols: 60, view: { open: ["a2"], hideDone: false, still: false, cleared: [] }, shift: 0 },
  { name: "narrow", cols: 34, view: { open: [], hideDone: false, still: false, cleared: [] }, shift: 0 },
  { name: "hide-done-still", cols: 60, view: { open: ["a1", "main"], hideDone: true, still: true, cleared: [] }, shift: 0 },
  { name: "quiet-cleared", cols: 60, view: { open: [], hideDone: false, still: false, cleared: ["a4"] }, shift: 200_000 },
];

const status = (s) => (s === "completed" ? "done" : s);
// The data lane's raw shape (view.js header) for the same input.
export const raw = () => ({
  sessions: [{
    agent: { address: "t1", space_name: "exampleapp", tab_name: "work", title: "", status: "idle", seq: 1, cwd: "/w/exampleapp", branch: "master" },
    seenAt: NOW,
    model: {
      terminal: "t1", sessionId: "sid",
      main: { name: "", model: plugin.model, ttlMs: HOUR, lastApiAt: plugin.main.at, turnMs: plugin.main.ms, startedAt: plugin.main.start, toolCount: 0, failCount: 0, tokens: 0, cached: 0, current: null, last: [], flashAt: plugin.main.flashAt },
      agents: plugin.list.map((a) => {
        const s = plugin.stats[a.id];
        return {
          id: a.id, parentId: a.parentId ?? null, orphan: false, name: a.name ?? null, description: a.description, status: status(a.status),
          endReason: s.end && s.end !== "answer" ? s.end : null, modelId: s.model, isStar: s.isStar === true, route: s.route ?? null,
          tokens: s.tokens, cached: s.cached, ttlMs: COLD, lastApiAt: s.at, toolCount: s.tools, failCount: s.fails,
          last: s.last, current: null, startedAt: s.start, endedAt: s.isDone ? s.at : null, lastActivityAt: s.at,
          turnMs: s.ms, turnStartedAt: s.since ?? null, sentToMain: s.isToMain === true, past: false,
          worktree: s.branch !== undefined, branch: s.branch ?? null, reportWords: s.report ?? null, flashAt: s.flashAt ?? null,
        };
      }),
    },
  }],
  others: [],
});
