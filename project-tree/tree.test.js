import assert from "node:assert/strict";
import { createGitCache, groupAgents } from "./tree.js";

const repos = { "/r": "/r/.git", "/r/sub": "/r/.git", "/wt": "/r/.git" };
let calls = 0, flaky = 0;
const exec = async (_c, _a, { cwd }) => {
  calls++;
  if (cwd === "/flaky" && flaky++ < 1) return { code: 128, stdout: "", stderr: "fatal: unable to access" };
  if (repos[cwd]) return { code: 0, stdout: repos[cwd] + "\n", stderr: "" };
  return { code: 128, stdout: "", stderr: "fatal: not a git repository (or any of the parent directories): .git" };
};
const cache = createGitCache(exec);
const places = [[null, "/r"], [null, "/r/sub"], [null, "/wt"], [null, "/notes"]];
await cache.ask(places);
const agents = ["/r", "/r/sub", "/wt", "/notes"].map((cwd, i) => ({ pane: "p" + i, address: "a" + i }));
const ps = ["/r", "/r/sub", "/wt", "/notes"].map((cwd, i) => ({ pane: "p" + i, cwd }));
const groups = groupAgents(agents, ps, cache);
assert.equal(groups.length, 2);
assert.deepEqual(groups.map((g) => [g.name, g.repo, g.agents.length]), [["r", true, 3], ["notes", false, 1]]);

// "not a git repository" is cached, not asked again.
const n = calls;
assert.deepEqual(cache.due(places), []);
await cache.ask(cache.due(places));
assert.equal(calls, n);

// Any other git error is retried.
assert.equal(cache.due([[null, "/flaky"]]).length, 1);
await cache.ask([[null, "/flaky"]]);
assert.equal(cache.due([[null, "/flaky"]]).length, 1);
await cache.ask([[null, "/flaky"]]);
assert.equal(cache.due([[null, "/flaky"]]).length, 0);
console.log("tree.test.js ok");

// Nesting: depth 2, working first then newest, orphans and cycles ignored.
{
  const { subagentTree, flatten, countStatus } = await import("./tree.js");
  const terms = [
    { address: "a0" },
    { address: "s1", parent: "a0", status: "idle", seq: 5 },
    { address: "s2", parent: "a0", status: "working", seq: 1 },
    { address: "s3", parent: "a0", status: "idle", seq: 9 },
    { address: "g1", parent: "s2", status: "idle", seq: 2 },
    { address: "x", parent: "gone", status: "idle", seq: 3 },
    { address: "c1", parent: "c2" }, { address: "c2", parent: "c1" },
  ];
  const tree = subagentTree(terms, "a0");
  assert.deepEqual(flatten(tree).map((n) => [n.term.address, n.depth]), [["s2", 1], ["g1", 2], ["s3", 1], ["s1", 1]]);
  assert.deepEqual(subagentTree(terms, "c1").map((n) => n.term.address), ["c2"]);
  assert.deepEqual(countStatus({ agents: [{ agent: { status: "working" } }, { agent: { status: "working" } }, { agent: { status: "done" } }] }), { working: 2, done: 1 });
  console.log("nesting ok");
}
{
  const { treeState } = await import("./tree.js");
  const mem = {}; // stands in for shared.json: value round-trips through JSON
  const st = treeState({ get: (k) => (k in mem ? JSON.parse(mem[k]) : undefined), set: (k, v) => { mem[k] = JSON.stringify(v); } });
  st.setColor("g1", "teal"); st.setColor("g2", "nope"); st.toggle("g1");
  assert.deepEqual([st.color("g1"), st.color("g2"), st.collapsed("g1"), st.collapsed("g2")], ["teal", null, true, false]);
  st.setColor("g1", null); st.toggle("g1");
  assert.deepEqual([st.color("g1"), st.collapsed("g1")], [null, false]);
  console.log("state ok");
}
{
  const { treeState, parsePlace, createGitCache, groupAgents } = await import("./tree.js");
  assert.deepEqual(parsePlace(" ~/dev/x/ ", "/home/me"), [null, "/home/me/dev/x"]);
  assert.deepEqual(parsePlace("vps:/srv/app", "/home/me"), ["vps", "/srv/app"]);
  assert.deepEqual([parsePlace("/", "/h"), parsePlace("notes", "/h"), parsePlace("", "/h")], [[null, "/"], null, null]);
  const mem = {};
  const st = treeState({ get: (k) => (k in mem ? JSON.parse(mem[k]) : undefined), set: (k, v) => { mem[k] = JSON.stringify(v); } });
  st.addProject(null, "/r/sub"); st.addProject("vps", "/srv/app"); st.addProject("vps", "/srv/app"); st.addProject(null, "/gone");
  st.removeProject(null, "/gone");
  assert.deepEqual(st.projects(), [[null, "/r/sub"], ["vps", "/srv/app"]]);
  // An added repo joins the group of its agents; an added remote folder gets an empty group.
  const cache = createGitCache(async (_c, _a, { cwd, on }) => (!on && cwd.startsWith("/r")
    ? { code: 0, stdout: "/r/.git\n", stderr: "" } : { code: 128, stdout: "", stderr: "fatal: not a git repository" }));
  await cache.ask([[null, "/r"], ...st.projects()]);
  const groups = groupAgents([{ pane: "p", address: "a" }], [{ pane: "p", cwd: "/r" }], cache, undefined, st.projects());
  assert.deepEqual(groups.map((g) => [g.name, g.agents.length, g.added, g.machine]), [["r", 1, [null, "/r/sub"], null], ["app", 0, ["vps", "/srv/app"], "vps"]]);
  // An agent on another machine: git runs there, and the same path gives a separate group with the machine name.
  const { machineOf } = await import("./tree.js");
  assert.deepEqual([machineOf("vps/t10"), machineOf("t1"), machineOf(undefined)], ["vps", null, null]);
  await cache.ask([["vps", "/r"]]);
  const two = groupAgents([{ pane: "p", address: "t1" }, { pane: "q", address: "vps/t2" }], [{ pane: "p", cwd: "/r" }, { pane: "q", cwd: "/r" }], cache, (a) => machineOf(a.address));
  assert.deepEqual(two.map((g) => [g.name, g.machine, g.agents.length]), [["r", null, 1], ["r", "vps", 1]]);
  console.log("projects ok");
}
{
  const { shellsOf, countStatus } = await import("./tree.js");
  const ps = [{ pane: "p1", terminal: "t1", cwd: "/r" }, { pane: "p2", terminal: "vps/t2", cwd: "/x", title: "", program: { name: "zsh" } }, { pane: "p3", terminal: null, mod: "beads" }];
  const shells = shellsOf(ps, [{ address: "t1" }]);
  assert.deepEqual(shells, [{ address: "vps/t2", pane: "p2", title: "zsh", status: null, shell: true }]);
  assert.deepEqual(countStatus({ agents: [{ agent: { status: "idle" } }, { agent: shells[0] }] }), { idle: 1, shell: 1 });
  console.log("shells ok");
}
