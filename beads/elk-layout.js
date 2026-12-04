// The ELK step of the beads mod, run by Node: `node elk-layout.js '<ELK graph JSON>'` prints the layout JSON.
// It is the old board's `new ELK().layout(graph)` with the same elkjs 0.9.3 build (vendor/elk.bundled.js, EPL-2.0).
// Not in the mod itself: Herdr's QuickJS stops a JS call after about 0.5 s (and the window waits while it runs),
// and ELK on the fixture with Closed shown needs more than that there (ss-3in.40 notes).
import "./vendor/elk.bundled.js"; // UMD: with no `module`, `define` or `window`, it sets `global.ELK`

const out = await new globalThis.ELK().layout(JSON.parse(process.argv[2]));
process.stdout.write(JSON.stringify(out));
