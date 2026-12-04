import { appHome, home, exec, readTextFile, writeTextFile, settings, themes, run } from "herdr";

export const themesDir = () => appHome() + "/themes";
export const layoutsDir = () => appHome() + "/layouts";

// Basenames of the .json files in dir, sorted; [] when the folder is missing.
export async function listJson(dir) {
  try {
    const r = await exec("ls", [dir]);
    if (r.code !== 0) return [];
    return r.stdout.split("\n").filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
  } catch { return []; }
}

export const readTheme = (name) => readTextFile(`${themesDir()}/${name}.json`);
// expected: the text last read (null for a new file); a stale snapshot rejects.
export const writeTheme = async (name, text, expected) => { await writeTextFile(`${themesDir()}/${name}.json`, text, expected); };

// The Claude Code theme file that mirrors the active Herdr theme (Claude Code uses it when settings.json has "theme": "custom:herdr").
export const claudeThemePath = () => home() + "/.claude/themes/herdr.json";
export const readClaudeTheme = () => readTextFile(claudeThemePath()); // null when missing
// Writes only a changed text; the text just read is the expected snapshot (null: a new file).
export async function writeClaudeTheme(text) {
  const cur = await readClaudeTheme();
  if (cur !== text) await writeTextFile(claudeThemePath(), text, cur);
}
// True when Claude Code selects the mirrored theme.
export async function claudeSelected() {
  try { return JSON.parse(await readTextFile(home() + "/.claude/settings.json")).theme === "custom:herdr"; } catch { return false; }
}

// null on success, else the error text.
export async function trashTheme(name) {
  try {
    const r = await exec("/usr/bin/trash", [`${themesDir()}/${name}.json`]);
    return r.code === 0 ? null : (r.stderr || r.stdout || `trash exited ${r.code}`).trim();
  } catch (e) { return String(e?.message || e); }
}

// Dark mode: settings().dark, else settings().appearance, else the macOS setting ("Dark", or an error in light mode).
export async function isDark() {
  const s = settings();
  if (typeof s.dark === "boolean") return s.dark; // AGENTS.md:880: settings().dark is the appearance now
  const a = s.appearance;
  if (a === "dark" || a === "light") return a === "dark";
  try { const r = await exec("defaults", ["read", "-g", "AppleInterfaceStyle"]); return r.code === 0 && r.stdout.trim() === "Dark"; } catch { return false; }
}

export function activeName(dark) {
  const s = settings();
  const n = typeof s.theme === "object" && s.theme ? (dark ? s.theme.dark : s.theme.light) : s.theme;
  return typeof n === "string" && n ? n : dark ? "graphite" : "paper"; // no theme set: Herdr's default for the mode
}

// Calls then(cx, true) once Herdr lists the theme, then(cx, false) after 3000 ms.
export function whenListed(cx, name, then) {
  let ms = 0;
  const done = (cx, ok) => { timer.cancel(); then(cx, ok); };
  const timer = cx.timer.every(100, (cx) => {
    ms += 100;
    if (themes().some((t) => t.name === name)) done(cx, true);
    else if (ms >= 3000) done(cx, false);
  });
}

export function switchTo(cx, name, then) {
  whenListed(cx, name, (cx, ok) => {
    try { if (ok) run("app.theme", { name }); } finally { then?.(cx, ok); }
  });
}

// The layout file and its click state (the helpers of net-badge/io.js).
export const layoutPath = (name) => `${appHome()}/layouts/${name}.json`;
export const statePath = (name) => `${appHome()}/layouts/.state/${name}.json`;
// True when the layout file is a symlink: layout.set would rewrite the repo file.
export async function isLink(path) {
  try { return (await exec("/bin/test", ["-L", path])).code === 0; } catch { return true; }
}
// The parsed JSON file, or null when it is missing or not valid.
export async function readJson(path) {
  try { const t = await readTextFile(path); return t === null ? null : JSON.parse(t); } catch { return null; }
}
