// Pure theme logic for the theme-editor mod. No herdr import.

export const BASE = ["background", "foreground", "selection", "cursor"];
export const PANELS = ["surface", "canvas", "chrome", "popover", "raised", "hover", "selected", "border", "input", "muted", "dim", "accent", "accent_foreground", "solid", "solid_foreground"];
export const STATUS = ["working", "blocked", "done", "idle", "unknown"];
export const ANSI = Array.from({ length: 16 }, (_, i) => `ansi${i}`);
// Claude Code colors (backgrounds, text, borders). Stored in "colors" as claude_<key>: Herdr drops unknown top-level keys but keeps unknown color names.
export const CLAUDE = [["userMessageBackground", "prompt"], ["userMessageBackgroundHover", "prompt hover"], ["bashMessageBackgroundColor", "shell entry"], ["memoryBackgroundColor", "memory"], ["selectionBg", "selection"], ["text", "text"], ["inactive", "dim text"], ["remember", "memory marker"], ["bashBorder", "shell border"], ["promptBorder", "input border"],
  ["diffAdded", "diff added"], ["diffRemoved", "diff removed"], ["diffAddedDimmed", "diff add dim"], ["diffRemovedDimmed", "diff del dim"], ["diffAddedWord", "diff add word"], ["diffRemovedWord", "diff del word"]]
  .map(([key, label]) => ({ key, label }));
const CLAUDE_KEYS = CLAUDE.map((c) => "claude_" + c.key);
export const GROUPS = [{ label: "Base", keys: BASE }, { label: "Panels", keys: PANELS }, { label: "Status", keys: STATUS }, { label: "Terminal", keys: ANSI }, { label: "Claude Code", keys: CLAUDE_KEYS }];
export const MAIN = ["background", "foreground", "accent"];
export const SELECTION_MIX = 0.3;

const OVERRIDE = [...PANELS, ...STATUS];

export const validHex = (v, alpha) => typeof v === "string" && (alpha ? /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/ : /^#[0-9a-fA-F]{6}$/).test(v);

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

export function mix(a, b, t) {
  const [x, y] = [rgb(a), rgb(b)];
  return "#" + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("");
}

const lum = (h) => {
  const [r, g, b] = rgb(h).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export function contrast(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

export const textOn = (bg, a, b) => (contrast(bg, b) > contrast(bg, a) ? b : a);

export function parseTheme(text) {
  let o;
  try { o = JSON.parse(text); } catch { return null; }
  const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!plain(o)) return null;
  for (const k of ["background", "foreground", "selection"]) if (!validHex(o[k], false)) return null;
  if ("cursor" in o && !validHex(o.cursor, false)) return null;
  if (!Array.isArray(o.ansi) || o.ansi.length !== 16 || !o.ansi.every((v) => validHex(v, false))) return null;
  if ("colors" in o && !(plain(o.colors) && Object.values(o.colors).every((v) => validHex(v, true)))) return null;
  return o;
}

export const serialize = (file) => JSON.stringify(file, null, 2) + "\n";

export function fromColors(colors) {
  const f = { background: colors.background, foreground: colors.foreground, selection: colors.selection };
  if (colors.cursor !== undefined) f.cursor = colors.cursor;
  f.ansi = ANSI.map((k) => colors[k]);
  const extra = Object.fromEntries(OVERRIDE.filter((k) => colors[k] !== undefined).map((k) => [k, colors[k]]));
  if (Object.keys(extra).length) f.colors = extra;
  return f;
}

export function setColor(file, key, value) {
  const v = value.toLowerCase();
  if (BASE.includes(key)) return { ...file, [key]: v };
  const i = ANSI.indexOf(key);
  if (i >= 0) return { ...file, ansi: file.ansi.map((c, j) => (j === i ? v : c)) };
  return { ...file, colors: { ...file.colors, [key]: v } };
}

export function resetColor(file, key) {
  const { colors, ...rest } = file;
  const next = { ...colors };
  delete next[key];
  return Object.keys(next).length ? { ...rest, colors: next } : rest;
}

export function applyMain(file, main) {
  const [background, foreground, accent] = [main.background, main.foreground, main.accent].map((v) => v.toLowerCase());
  return {
    ...file, background, foreground, cursor: foreground,
    selection: mix(background, accent, SELECTION_MIX),
    colors: { ...Object.fromEntries(Object.entries(file.colors ?? {}).filter(([k]) => k.startsWith("claude_"))), accent, accent_foreground: textOn(accent, background, foreground) },
  };
}

export const overrideCount = (file) => Object.keys(file.colors ?? {}).filter((k) => k !== "accent" && k !== "accent_foreground" && !k.startsWith("claude_")).length;

// The Claude Code theme file for a Herdr theme file: only valid #rrggbb values, in CLAUDE order.
export function claudeTheme(file, light) {
  const overrides = {};
  for (const { key } of CLAUDE) { const v = file?.colors?.["claude_" + key]; if (validHex(v, false)) overrides[key] = v; }
  return { name: "Herdr", base: light ? "light" : "dark", overrides };
}

export function rows(file, colors, level) {
  const value = (key) => file?.colors?.[key] ?? (BASE.includes(key) ? file?.[key] : file?.ansi?.[ANSI.indexOf(key)]) ?? colors[key] ?? "";
  if (level === "main") return MAIN.map((key) => ({ group: "Main colors", key, value: value(key), override: false, alpha: false }));
  return GROUPS.flatMap(({ label, keys }) => keys.map((key) => {
    const c = CLAUDE_KEYS.indexOf(key);
    if (c >= 0) return { group: label, key, label: CLAUDE[c].label, value: value(key), override: file?.colors?.[key] !== undefined, alpha: false };
    return { group: label, key, value: value(key), override: OVERRIDE.includes(key) && file?.colors?.[key] !== undefined, alpha: OVERRIDE.includes(key) };
  }));
}

// Color picker math (copied from net-badge/model.js). h 0..360, s and v 0..1. Both give null or clamp, never throw.
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const byte = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, "0");

export function hsvToHex(h, s, v) {
  s = clamp(s, 0, 1); v = clamp(v, 0, 1);
  const c = v * s, hp = (((h % 360) + 360) % 360) / 60, x = c * (1 - Math.abs((hp % 2) - 1)), m = v - c;
  const [r, g, b] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  return `#${byte((r + m) * 255)}${byte((g + m) * 255)}${byte((b + m) * 255)}`;
}

export function hexToHsv(hex) {
  if (!validHex(hex, false)) return null;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d > 0) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max === 0 ? 0 : d / max, v: max };
}

// The swatches of the color popup: the valid colors of the entries (background, then badge), then the fixed set.
// max caps the total: the fixed set always stays whole, the entry colors are cut from the end.
export function swatchColors(entries, fixed, max = Infinity) {
  const seen = new Set(), out = [];
  const add = (c) => {
    const k = validHex(c, false) ? c.toLowerCase() : null;
    if (k && !seen.has(k)) { seen.add(k); out.push(k); }
  };
  for (const e of entries) { add(e?.background?.color); add(e?.badge?.color); }
  for (const c of fixed) add(c);
  const keep = new Set(fixed.map((c) => String(c).toLowerCase()));
  let room = Math.max(max - out.filter((c) => keep.has(c)).length, 0);
  return out.filter((c) => keep.has(c) || room-- > 0);
}

// ---- terminal look: fields of the layout root (window blur, spacing, text weight) ----

// pad_v / pad_h are the two halves of terminal_padding. step: the +/- buttons are not used, only the limits.
export const LOOK = [
  { key: "font_weight", label: "Font weight", hint: "100–900, default 500", min: 100, max: 900, int: true },
  { key: "terminal_line_height", label: "Line height", hint: "0.8–2, default 1", min: 0.8, max: 2 },
  { key: "terminal_cell_width", label: "Letter spacing", hint: "0.8–2, default 1", min: 0.8, max: 2 },
  { key: "pad_v", label: "Padding top/bottom", hint: "px", min: 0, max: 200 },
  { key: "pad_h", label: "Padding left/right", hint: "px", min: 0, max: 200 },
];

const plainObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// The field texts for a layout root: "" where the root does not set the value.
export function lookValues(root) {
  const r = plainObj(root) ? root : {}, p = r.terminal_padding;
  const pad = Array.isArray(p) ? [p[0], p[1] ?? p[0]] : typeof p === "number" ? [p, p] : [undefined, undefined];
  const text = (n) => (typeof n === "number" ? String(Math.round(n * 1000) / 1000) : ""); // Herdr writes 32-bit floats back
  return { font_weight: text(r.font_weight), terminal_line_height: text(r.terminal_line_height), terminal_cell_width: text(r.terminal_cell_width), pad_v: text(pad[0]), pad_h: text(pad[1]) };
}

// A typed value: undefined for an empty field (remove the key), the number, or null when it is not valid.
export function lookNumber(key, text) {
  const f = LOOK.find((l) => l.key === key), s = String(text ?? "").trim();
  if (!f) return null;
  if (s === "") return undefined;
  const n = Number(s);
  return Number.isFinite(n) && n >= f.min && n <= f.max && (!f.int || Number.isInteger(n)) ? n : null;
}

// A copy of root with the edits ({ key: number | undefined | boolean }); undefined or false removes the key.
// One empty padding half counts as 0; two empty halves remove terminal_padding.
export function applyLookEdits(root, edits) {
  const out = JSON.parse(JSON.stringify(root));
  const cur = lookValues(out), pad = { pad_v: cur.pad_v, pad_h: cur.pad_h };
  for (const [k, v] of Object.entries(edits)) {
    if (k === "pad_v" || k === "pad_h") pad[k] = v === undefined ? "" : String(v);
    else if (v === undefined || v === false) delete out[k];
    else out[k] = v;
  }
  if ("pad_v" in edits || "pad_h" in edits) {
    if (pad.pad_v === "" && pad.pad_h === "") delete out.terminal_padding;
    else out.terminal_padding = [Number(pad.pad_v) || 0, Number(pad.pad_h) || 0];
  }
  return out;
}

// Node fields a click in layouts/.state/<name>.json can set with the same shape as the layout file.
const NODE_CLICKS = ["size", "hidden", "active", "theme", "colors", "font", "font_size", "font_weight", "ui_font", "background", "window_blur", "terminal_opacity", "terminal_padding", "terminal_line_height", "terminal_cell_width", "terminal_scroll_speed"];

// layout.set replaces the tree and drops the clicks, so put them into the tree first (copied from net-badge/model.js).
// state: the parsed .state file (null: none). skipped: clicks that cannot be folded (do not call layout.set then).
export function foldClicks(tree, state) {
  if (!plainObj(state)) return { tree, skipped: [] };
  const out = JSON.parse(JSON.stringify(tree)), skipped = [];
  const byId = new Map();
  const walk = (n) => { if (!plainObj(n)) return; if (n.id) byId.set(n.id, n); (n.children ?? []).forEach(walk); };
  walk(out);
  for (const [id, fields] of Object.entries(plainObj(state.nodes) ? state.nodes : {})) {
    const node = byId.get(id);
    if (!node || !plainObj(fields)) continue; // a node the file no longer has
    for (const [k, v] of Object.entries(fields)) {
      if (NODE_CLICKS.includes(k)) node[k] = v; else skipped.push(`${id}.${k}`);
    }
  }
  for (const [k, v] of Object.entries(state)) {
    if (k === "nodes" || k === "file") continue;
    if (NODE_CLICKS.includes(k)) out[k] = v; else skipped.push(k);
  }
  return { tree: out, skipped };
}
