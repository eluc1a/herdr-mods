// Pure bead logic for the beads mod. No herdr import. Ported from ~/dev/beads-ui/graph.js
// and src/app/dashboard/beads/model.ts (the ExampleApp Beads Board).

// This folder, from this module's path in a stack trace (Herdr: "(/dir/model.js?v=1:..)", Node: "file:///dir/model.js:..").
// shortcut: Herdr has no import.meta.url; use it if Herdr adds it.
const DIR = /(?:\(|file:\/\/)(\/[^()]*?)\/model\.js[?:]/.exec(new Error().stack)?.[1] ?? ".";

export const STATES = ["in_progress", "ready", "blocked", "deferred", "closed"];

// From here to buildElkGraph: ~/dev/beads-ui/graph.js unchanged, so ELK gets the same graph as the old board.
export const NODE_W = 230;
export const NODE_H = 84;

// bd stores open/in_progress/closed/deferred; "blocked" and "ready" depend on open blockers.
export function deriveStates(issues) {
  const byId = new Map(issues.map((i) => [i.id, i]));
  const states = new Map();
  for (const i of issues) {
    if (i.status !== 'open') {
      states.set(i.id, i.status);
      continue;
    }
    const blocked = (i.dependencies || []).some((d) => {
      if (d.type !== 'blocks') return false;
      const dep = byId.get(d.depends_on_id);
      return dep && dep.status !== 'closed';
    });
    states.set(i.id, blocked ? 'blocked' : 'ready');
  }
  return states;
}

// Epics become compound nodes holding their children; "blocks" deps become
// edges from blocker to blocked so the graph reads left-to-right in work order.
export function buildElkGraph(issues) {
  const ids = new Set(issues.map((i) => i.id));
  const epics = new Map();
  for (const i of issues) {
    if (i.issue_type === 'epic') {
      epics.set(i.id, {
        id: i.id,
        labels: [{ text: `${i.id}  ${i.title}`, width: NODE_W, height: 18 }],
        layoutOptions: { 'elk.padding': '[top=34,left=16,bottom=16,right=16]' },
        children: [],
      });
    }
  }
  const root = [];
  for (const i of issues) {
    if (epics.has(i.id)) continue;
    const node = { id: i.id, width: NODE_W, height: NODE_H };
    const parent = i.parent && epics.get(i.parent);
    (parent ? parent.children : root).push(node);
  }
  for (const e of epics.values()) root.push(e);

  const edges = [];
  for (const i of issues) {
    for (const d of i.dependencies || []) {
      if (d.type !== 'blocks' || !ids.has(d.depends_on_id)) continue;
      edges.push({
        id: `${d.depends_on_id}->${i.id}`,
        sources: [d.depends_on_id],
        targets: [i.id],
      });
    }
  }

  return {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.spacing.nodeNode': '22',
      'elk.layered.spacing.nodeNodeBetweenLayers': '60',
      'elk.spacing.edgeNode': '16',
      'elk.layered.spacing.edgeEdgeBetweenLayers': '10',
    },
    children: root,
    edges,
  };
}

export function counts(issues) {
  const c = Object.fromEntries(STATES.map((s) => [s, 0]));
  for (const s of deriveStates(issues).values()) c[s] = (c[s] || 0) + 1;
  return c;
}

/** The beads the board lays out: all, or all but closed ones (the legend Closed toggle). */
export const shownIssues = (issues, showClosed) => (showClosed ? issues : issues.filter((i) => i.status !== "closed"));

/** model.ts flatten: absolute boxes (epics hold children in their own coordinates) and edge polylines. */
export function flatten(out) {
  const boxes = new Map();
  const walk = (n, ox, oy) => {
    for (const c of n.children ?? []) {
      const b = { id: c.id, x: ox + (c.x ?? 0), y: oy + (c.y ?? 0), w: c.width ?? 0, h: c.height ?? 0, epic: !!c.labels };
      boxes.set(c.id, b);
      walk(c, b.x, b.y);
    }
  };
  walk(out, 0, 0);
  const edges = (out.edges ?? []).map((e) => {
    // elkjs sets `container`: the node whose coordinates the edge uses.
    const c = boxes.get(e.container ?? "") ?? { x: 0, y: 0 };
    const s = e.sections?.[0];
    const pts = s ? [s.startPoint, ...(s.bendPoints ?? []), s.endPoint].map((p) => [p.x + c.x, p.y + c.y]) : [];
    return { id: e.id, src: e.sources[0], tgt: e.targets[0], pts };
  });
  return { boxes, edges };
}

/** model.ts layoutKey: bead order, epics, the epic of each bead and the blocks edges. Text and status do not move boxes. */
export function layoutKey(issues) {
  const ids = new Set(issues.map((i) => i.id));
  const epics = new Set(issues.filter((i) => i.issue_type === "epic").map((i) => i.id));
  return JSON.stringify(issues.map((i) => [
    i.id,
    epics.has(i.id) ? 1 : 0,
    epics.has(i.parent ?? "") ? i.parent : "",
    (i.dependencies ?? []).filter((d) => d.type === "blocks" && ids.has(d.depends_on_id)).map((d) => d.depends_on_id),
  ]));
}

/**
 * The old board's layout: elkjs on buildElkGraph, flattened. ELK runs in Node (elk-layout.js), started by `run`,
 * which is herdr's exec in the mod. One run per bd data change or Closed toggle.
 */
export async function layoutBoard(issues, run) {
  const r = await run("node", [`${DIR}/elk-layout.js`, JSON.stringify(buildElkGraph(issues))]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().slice(0, 500) || `node exited with ${r.code}`);
  return flatten(JSON.parse(r.stdout));
}

/** Legend focus: one status at a time. Click once to highlight, again to filter, again to reset. */
export function nextFocus(cur, clicked) {
  if (cur?.status !== clicked) return { status: clicked, mode: "highlight" };
  return cur.mode === "highlight" ? { status: clicked, mode: "filter" } : null;
}

/** `start` plus every id reachable from it along edges (blocker -> dependent). */
function downstream(edges, start) {
  const next = new Map();
  for (const e of edges) next.set(e.src, [...(next.get(e.src) || []), e.tgt]);
  const seen = new Set(), todo = [...start];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    todo.push(...(next.get(id) || []));
  }
  return seen;
}

/**
 * model.ts focusView: the beads and edges that stay in focus, null for both means show everything.
 * Highlight: the status plus all downstream beads. Filter: only the beads with the status.
 * An epic stays when one of its children stays (`parentOf` maps child id to epic id).
 */
export function focusView(states, edges, focus, parentOf = new Map()) {
  if (!focus) return { nodes: null, edges: null };
  const own = [...states].filter(([, s]) => s === focus.status).map(([id]) => id);
  const nodes = focus.mode === "highlight" ? downstream(edges, own) : new Set(own);
  for (const id of [...nodes]) {
    const epic = parentOf.get(id);
    if (epic) nodes.add(epic);
  }
  const keep = focus.mode === "highlight" ? (e) => nodes.has(e.src) : (e) => nodes.has(e.src) && nodes.has(e.tgt);
  return { nodes, edges: new Set(edges.filter(keep).map((e) => e.id)) };
}

/**
 * The old board's SVG arrowhead at the end of `pts`: marker viewBox 10x10, path M0 0L10 5L0 10z, refX 9, refY 5,
 * markerWidth/Height 7 in stroke-width units, orient auto. Returns the triangle tip, then the two base corners.
 */
export function arrowHead(pts, strokeWidth) {
  const [x, y] = pts[pts.length - 1], [px, py] = pts[pts.length - 2];
  const len = Math.hypot(x - px, y - py) || 1, ux = (x - px) / len, uy = (y - py) / len, s = 0.7 * strokeWidth;
  const bx = x - 9 * s * ux, by = y - 9 * s * uy;
  return [[x + s * ux, y + s * uy], [bx + 5 * s * uy, by - 5 * s * ux], [bx - 5 * s * uy, by + 5 * s * ux]];
}

/**
 * Zoom factor for one Cmd + scroll event. One mouse wheel notch (1 line, or 50 px) is one button step (x1.25), a trackpad
 * sends many small pixel deltas that multiply smoothly. GPUI's delta.y > 0 means the content moves down (wheel up, natural
 * scrolling already applied), as in Figma and Preview: that zooms in. Per-event units are clamped to 3 notches.
 */
export function wheelZoomFactor(delta, deltaLines) {
  const units = deltaLines ? deltaLines.y : delta.y / 50;
  return Math.pow(1.25, Math.max(-3, Math.min(3, units || 0)));
}
