// Runs the plugin's own ui.render handler (register.tsx) on the plugin side of fixture.js and writes golden.json.
//   bun harness.js            writes golden.json next to this file
// The plugin source is read only: it is copied to a temp dir, with KEY_W = 0, because the engine draws the hotkey text
// (`1: `) that the Herdr board must not draw (owner: "don't include hot keys."). KEY_W is the only patched line.
import { mkdirSync, writeFileSync, readFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { NOW, scenarios, plugin } from "./fixture.js";

const SRC = process.env.PLUGIN || join(homedir(), ".claude/plugins/cache/claude-mods/agent-board/0.3.1/hooks");
const dir = join(tmpdir(), `board-harness-${process.pid}`);
mkdirSync(join(dir, "hooks"), { recursive: true });
mkdirSync(join(dir, "node_modules/claude-code"), { recursive: true });
mkdirSync(join(dir, "node_modules/react"), { recursive: true });
for (const f of ["diagram.ts", "route.ts"]) copyFileSync(join(SRC, f), join(dir, "hooks", f));
const reg = readFileSync(join(SRC, "register.tsx"), "utf8");
if (!reg.includes("const KEY_W = 3")) throw new Error("register.tsx changed: KEY_W is not 3");
writeFileSync(join(dir, "hooks/register.tsx"), reg.replace("const KEY_W = 3", "const KEY_W = 0"));
writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { jsx: "react-jsx", jsxImportSource: "react" } }));
writeFileSync(join(dir, "node_modules/claude-code/index.js"), `
export const atom = (key, init) => ({ key, init });
export const read = async ($, a) => $.store[a.key.key] ?? a.init;
export const update = async ($, a, fn) => { $.store[a.key.key] = fn(await read($, a)); };`);
for (const f of ["jsx-runtime.js", "jsx-dev-runtime.js"]) writeFileSync(join(dir, "node_modules/react", f), `
export const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
export const jsxs = jsx; export const jsxDEV = jsx; export const Fragment = 'Fragment';`);

const { register } = await import(join(dir, "hooks/register.tsx"));
let render;
register((name, opts, fn) => { if (opts?.component === "Pane") render = fn; });

// Text keeps its runs; a row Box joins its children into one line; a column Box stacks them.
const kids = (c) => (Array.isArray(c) ? c.flatMap(kids) : c === undefined || c === null || c === false ? [] : [c]);
const runs = (n) => {
  if (typeof n === "string") return [{ text: n, color: null }];
  const ch = kids(n.props.children);
  if (n.type === "Text") return [{ text: ch.join(""), color: n.props.color ?? null, ...(n.props.inverse ? { inverse: true } : {}), ...(n.props.bold ? { bold: true } : {}) }];
  return ch.flatMap(runs);
};
const lines = (n) => {
  if (typeof n === "string" || n.type === "Text" || n.type === "Button") return [runs(n)];
  const ch = kids(n.props.children);
  if (n.props.flexDirection === "row") return [ch.flatMap(runs)];
  return ch.flatMap(lines);
};

const golden = {};
for (const sc of scenarios) {
  const now = NOW + sc.shift;
  const $ = {
    store: { agents: { main: plugin.main, ...plugin.stats }, view: sc.view },
    ui: { resolve: () => ({ Box: "Box", Text: "Text", Button: "Button" }) },
    clock: { now: async () => now },
    agent: { list: async () => plugin.list },
    session: { model: async () => plugin.model },
  };
  const tree = await render($, { props: { bodyColumns: sc.cols, placement: "inline" } });
  golden[sc.name] = lines(tree).map((r) => ({ text: r.map((x) => x.text).join(""), runs: r }));
}
writeFileSync(new URL("golden.json", import.meta.url), JSON.stringify(golden, null, 1) + "\n");
rmSync(dir, { recursive: true, force: true });
for (const [k, v] of Object.entries(golden)) console.log(`--- ${k}\n${v.map((l) => l.text).join("\n")}`);
