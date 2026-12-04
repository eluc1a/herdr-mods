import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { STATES, deriveStates, counts, nextFocus, focusView, buildElkGraph, layoutKey, layoutBoard, shownIssues, arrowHead, wheelZoomFactor } from "./model.js";

const dep = (on, type = "blocks") => ({ depends_on_id: on, type });
const bead = (id, status, extra = {}) => ({ id, title: id, status, issue_type: "task", priority: 1, ...extra });
const fixture = () => JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url)));
// herdr's exec, in Node: the mod passes exec to layoutBoard, the test passes this.
const run = async (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 8 << 20 });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

// The old ExampleApp Beads Board: ~/dev/beads-ui/graph.js (buildElkGraph), elkjs 0.9.3 from node_modules, model.ts (flatten).
const SS = process.env.EXAMPLEAPP_DIR || `${homedir()}/dev/exampleapp`;
const OLD = {
  graph: `${homedir()}/dev/beads-ui/graph.js`,
  elk: `${SS}/node_modules/elkjs/lib/elk.bundled.js`,
  model: `${SS}/src/app/dashboard/beads/model.ts`,
};
const noOld = !Object.values(OLD).every(existsSync) && "the old board sources are not here";

test("parity with the old board: same ELK graph, node boxes and edge points (fixture, Closed shown and hidden)", { skip: noOld }, async () => {
  const require = createRequire(import.meta.url);
  const old = require(OLD.graph), ELK = require(OLD.elk), oldModel = await import(OLD.model);
  assert.ok(readFileSync(new URL("./vendor/elk.bundled.js", import.meta.url)).equals(readFileSync(OLD.elk)), "vendor/elk.bundled.js is elkjs 0.9.3 unchanged");
  for (const closed of [true, false]) {
    const issues = shownIssues(fixture(), closed);
    assert.deepEqual(buildElkGraph(issues), old.buildElkGraph(issues));
    assert.equal(layoutKey(issues), oldModel.layoutKey(issues));
    const want = oldModel.flatten(await new ELK().layout(old.buildElkGraph(issues)));
    const got = await layoutBoard(issues, run);
    assert.ok(want.boxes.size > 30 && want.edges.length > 10);
    assert.deepEqual([...got.boxes], [...want.boxes]);
    const d = (e) => e.pts.map(([x, y], i) => `${i ? "L" : "M"}${x},${y}`).join("");
    assert.deepEqual(got.edges.map((e) => ({ id: e.id, src: e.src, tgt: e.tgt, d: d(e) })), want.edges);
    // Legend focus on the same edges, every status and mode.
    const states = deriveStates(fixture());
    const parentOf = new Map(issues.flatMap((i) => (i.parent && got.boxes.get(i.parent)?.epic ? [[i.id, i.parent]] : [])));
    for (const status of STATES) for (const mode of ["highlight", "filter"])
      assert.deepEqual(focusView(states, got.edges, { status, mode }, parentOf), oldModel.focusView(states, want.edges, { status, mode }, parentOf));
  }
});

test("layoutBoard: a failed node run rejects with its message", async () => {
  await assert.rejects(layoutBoard([bead("a", "open")], async () => ({ code: 1, stdout: "", stderr: "boom\n" })), /boom/);
});

test("deriveStates: open splits into ready and blocked", () => {
  const s = deriveStates([
    bead("x", "open"), bead("r", "open"), bead("b", "open", { dependencies: [dep("x")] }),
    bead("c", "open", { dependencies: [dep("done")] }), bead("pc", "open", { dependencies: [dep("x", "parent-child")] }),
    bead("done", "closed"), bead("i", "in_progress"), bead("d", "deferred"),
  ]);
  assert.deepEqual([...s], [["x", "ready"], ["r", "ready"], ["b", "blocked"], ["c", "ready"], ["pc", "ready"], ["done", "closed"], ["i", "in_progress"], ["d", "deferred"]]);
});

test("fixture from bd list --all --json: counts", () => {
  const issues = fixture();
  const c = counts(issues);
  assert.equal(Object.values(c).reduce((a, b) => a + b, 0), issues.length);
  assert.deepEqual(c, { in_progress: 4, ready: 22, blocked: 10, deferred: 0, closed: 253 });
  assert.equal(shownIssues(issues, false).length, issues.length - c.closed);
  assert.equal(shownIssues(issues, true), issues);
});

test("nextFocus and focusView: highlight keeps downstream, filter keeps the status, an epic stays with its child", () => {
  assert.deepEqual(nextFocus(null, "ready"), { status: "ready", mode: "highlight" });
  assert.deepEqual(nextFocus({ status: "ready", mode: "highlight" }, "ready"), { status: "ready", mode: "filter" });
  assert.equal(nextFocus({ status: "ready", mode: "filter" }, "ready"), null);
  assert.deepEqual(nextFocus({ status: "ready", mode: "filter" }, "blocked"), { status: "blocked", mode: "highlight" });
  const states = new Map([["a", "ready"], ["b", "blocked"], ["c", "blocked"], ["i", "in_progress"], ["e", "deferred"]]);
  const edges = [{ id: "a->b", src: "a", tgt: "b" }, { id: "b->c", src: "b", tgt: "c" }, { id: "i->c", src: "i", tgt: "c" }];
  assert.deepEqual(focusView(states, edges, null), { nodes: null, edges: null });
  const h = focusView(states, edges, { status: "ready", mode: "highlight" }, new Map([["b", "e"]]));
  assert.deepEqual([...h.nodes].sort(), ["a", "b", "c", "e"]);
  assert.deepEqual([...h.edges].sort(), ["a->b", "b->c"]);
  const f = focusView(states, edges, { status: "blocked", mode: "filter" });
  assert.deepEqual([...f.nodes].sort(), ["b", "c"]);
  assert.deepEqual([...f.edges], ["b->c"]);
});

test("layoutKey: titles and status keep the layout, a new blocks edge changes it", () => {
  const a = [bead("a", "open"), bead("b", "open")];
  assert.equal(layoutKey(a), layoutKey([{ ...a[0], title: "new", status: "closed" }, a[1]]));
  assert.notEqual(layoutKey(a), layoutKey([a[0], { ...a[1], dependencies: [dep("a")] }]));
});

test("arrowHead: the old SVG marker (refX 9, refY 5, size 7 x stroke width) at the edge end", () => {
  const close = (got, want) => got.forEach((p, i) => p.forEach((v, j) => assert.ok(Math.abs(v - want[i][j]) < 1e-9, `${got} vs ${want}`)));
  // 1.3 px stroke: one marker unit is 0.91 px; the tip is 1 unit past the end, the base 9 units before, 5 units each side.
  close(arrowHead([[60, 50], [100, 50]], 1.3), [[100.91, 50], [91.81, 45.45], [91.81, 54.55]]);
  close(arrowHead([[0, 0], [0, 10]], 1), [[0, 10.7], [3.5, 3.7], [-3.5, 3.7]]);
});

test("wheelZoomFactor: one notch is one button step, sign follows delta.y, trackpad is smooth", () => {
  assert.equal(wheelZoomFactor({ x: 0, y: 1 }, { x: 0, y: 1 }), 1.25);
  assert.equal(wheelZoomFactor({ x: 0, y: -1 }, { x: 0, y: -1 }), 0.8);
  assert.equal(wheelZoomFactor({ x: 0, y: 50 }), 1.25);
  const small = wheelZoomFactor({ x: 0, y: 2 });
  assert.ok(small > 1 && small < 1.02);
  assert.ok(Math.abs(Array(25).fill(2).reduce((a) => a * small, 1) - 1.25) < 1e-9);
  assert.equal(wheelZoomFactor({ x: 0, y: 0 }), 1);
  assert.equal(wheelZoomFactor({ x: 0, y: 5000 }), 1.25 ** 3);
});
