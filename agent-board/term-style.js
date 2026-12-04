// The look of the /board plugin pane, as shared numbers (bead ss-3in.42). Pure: no Herdr imports, so plain node loads it.
// The plugin draws text cells in a terminal. The Herdr mod draws the same cells: one monospace font, one fixed cell size.
// Source: ~/.claude/plugins/cache/claude-mods/agent-board/0.3.1/hooks/register.tsx:38-41 (palette, lane colors).

export const FONT = "Menlo"; // a monospace font on every Mac; its advance is 0.602 em
export const FONT_SIZE = 12;
export const CELL = 7.2246; // px of one cell: 12 * 1233 / 2048 (Menlo hmtx advance)
export const LINE_H = 14; // px of one line: Menlo ascent + descent = 2384 / 2048 em = 13.97 px, so the box line glyphs meet
export const LINE_MULT = 1.164; // the same height as a line_height multiplier (gpui-kit.d.ts:1362)
export const DEFAULT_COLS = 46; // the plugin's WIDTH (register.tsx:23), used before the first layout

// The plugin's own dark palette (register.tsx:38). The board reads the same under any Herdr theme.
export const PALETTE = { bg: "#141019", text: "#e6e1f2", muted: "#9d97b8", working: "#ffb055", done: "#8bd6a8", failed: "#ff8f9b", soon: "#f2d27a" };
// The view model (view.js) names a color by a theme key or a lane hex. This maps each key to the plugin color.
const KEYS = { working: PALETTE.working, muted: PALETTE.muted, dim: PALETTE.muted, idle: PALETTE.muted, done: PALETTE.done, ansi1: PALETTE.failed, blocked: PALETTE.soon, foreground: "#f2f2f2" };
export const termColor = (key) => KEYS[key] ?? key;

// on_size_change reports logical px, and those include the app zoom (settings().zoom, 1.2 on the owner's Mac). Every size the
// mod sets (w, text_size, CELL) is a design px that Herdr multiplies by the zoom. So the board is logical / zoom design px wide.
// Without this the board drew zoom times too many cells, and the right side of every box ran past the board edge (ss-3in.42).
export const designPx = (logical, zoom) => (zoom > 0 ? logical / zoom : logical);

// How many cells fit in `px` of width. 0 or less (before the first layout) gives the default.
export const colsFor = (px, pad = 0, cell = CELL) => (px > 0 ? Math.max(20, Math.floor((px - 2 * pad) / cell)) : DEFAULT_COLS);

// The board font (ss-3in.46): { family, cell: px of one cell at FONT_SIZE, line: px of one row at FONT_SIZE, size: px }.
// The default is the plugin's. gpui-kit has no text-measure call, so FONT_SCRIPT measures with AppKit (osascript, once per
// opening of the font list) at FONT_SIZE; sizedFont scales those numbers to the chosen size.
export const SIZE_MIN = 9;
export const SIZE_MAX = 20;
export const DEFAULT_FONT = { family: FONT, cell: CELL, line: LINE_H, size: FONT_SIZE };
// A saved size, kept in the range; none (a value saved before the size buttons) is FONT_SIZE.
const sizeOf = (s) => (Number.isFinite(s) ? Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(s))) : FONT_SIZE);
const validFont = (x) => typeof x?.family === "string" && x.family !== "" && x.cell >= 3 && x.cell <= 30 && x.line >= 6 && x.line <= 60;
// A stored choice, checked; anything else is the default. shortcut: a family removed from the Mac after the choice falls back
// in gpui and its cells may drift; pick a font again then.
export const fontOf = (x) => (validFont(x) ? { family: x.family, cell: x.cell, line: x.line, size: sizeOf(x.size) } : DEFAULT_FONT);
// What the views draw with: an advance scales linearly with the size, so the cell is the measured advance per px of size
// times the size; the row height scales the same way. No new measure per size.
export const sizedFont = (f) => {
  const size = sizeOf(f.size);
  const k = size / FONT_SIZE;
  return { family: f.family, cell: f.cell * k, line: Math.round(f.line * k), size };
};
// The board draws text on a cell grid, so only a family whose board glyphs all have the advance of "M" keeps it: a
// proportional font, or a mono font without box glyphs (the fallback glyph has another advance), is left out.
// argv: the families to measure (fonts()); none: every family AppKit knows. Prints [{ family, cell, line }].
export const FONT_PROBE = ["i", "W", ".", "─", "│", "╭", "●", "·", "…"];
export const FONT_SCRIPT = `ObjC.import("AppKit");
function run(argv) {
  var fm = $.NSFontManager.sharedFontManager;
  var fams = argv.length ? argv : ObjC.deepUnwrap(fm.availableFontFamilies);
  var probe = ${JSON.stringify(FONT_PROBE)};
  var out = [];
  for (var i = 0; i < fams.length; i++) {
    var f = fm.fontWithFamilyTraitsWeightSize(fams[i], 0, 5, ${FONT_SIZE});
    if (!f || f.isNil()) continue;
    var at = $.NSDictionary.dictionaryWithObjectForKey(f, $.NSFontAttributeName);
    var w = function (s) { return $(s.repeat(10)).sizeWithAttributes(at).width / 10; };
    var cell = w("M"), ok = cell > 0;
    for (var j = 0; j < probe.length && ok; j++) ok = Math.abs(w(probe[j]) - cell) < 0.02;
    if (ok) out.push({ family: fams[i], cell: Math.round(cell * 10000) / 10000, line: Math.round(f.ascender - f.descender) });
  }
  return JSON.stringify(out);
}`;
export const parseFonts = (text) => {
  const a = JSON.parse(text);
  return Array.isArray(a) ? a.filter(validFont).map(fontOf) : [];
};
