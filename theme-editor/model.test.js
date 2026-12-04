import test from "node:test";
import assert from "node:assert/strict";
import { ANSI, SELECTION_MIX, validHex, mix, contrast, textOn, parseTheme, serialize, fromColors, setColor, resetColor, applyMain, overrideCount, rows, CLAUDE, GROUPS, claudeTheme, hsvToHex, hexToHsv, swatchColors, lookValues, lookNumber, applyLookEdits, foldClicks } from "./model.js";

const ATOM = {
  background: "#21252b", foreground: "#abb2bf", selection: "#323844", cursor: "#abb2bf",
  ansi: ["#454c59", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#abb2bf", "#767676", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#abb2bf"],
};

test("validHex", () => {
  assert.equal(validHex("#abcdef", false), true);
  assert.equal(validHex("#ABCDEF", false), true);
  for (const v of ["#12", "#12345", "#abc", "abcdef", "#ggggggg", ""]) assert.equal(validHex(v, false), false);
  assert.equal(validHex("#ffffff0e", false), false);
  assert.equal(validHex("#ffffff0e", true), true);
});
test("mix", () => {
  assert.equal(mix("#000000", "#ffffff", 0.5), "#808080");
  assert.equal(mix("#21252b", "#61afef", 0), "#21252b");
  assert.equal(mix("#21252b", "#61AFEF", 1), "#61afef");
});
test("contrast and textOn", () => {
  assert.ok(Math.abs(contrast("#000000", "#ffffff") - 21) < 0.01);
  assert.equal(contrast("#777777", "#777777"), 1);
  assert.equal(textOn("#000080", "#21252b", "#ffffff"), "#ffffff");
});
test("parseTheme rejects bad files", () => {
  assert.equal(parseTheme("{"), null);
  assert.equal(parseTheme("[]"), null);
  assert.equal(parseTheme("null"), null);
  assert.equal(parseTheme(JSON.stringify({ ...ATOM, background: undefined })), null);
  assert.equal(parseTheme(JSON.stringify({ ...ATOM, cursor: "nope" })), null);
  assert.equal(parseTheme(JSON.stringify({ ...ATOM, ansi: ATOM.ansi.slice(0, 15) })), null);
  assert.equal(parseTheme(JSON.stringify({ ...ATOM, colors: [] })), null);
  assert.equal(parseTheme(JSON.stringify({ ...ATOM, colors: { border: 5 } })), null);
  assert.equal(parseTheme(JSON.stringify({ ...ATOM, colors: { border: "#ffffff0e" } })).colors.border, "#ffffff0e");
  assert.deepEqual(parseTheme(serialize(ATOM)), ATOM);
});
test("setColor and resetColor", () => {
  const a = setColor(ATOM, "background", "#ABCDEF");
  assert.equal(a.background, "#abcdef");
  assert.equal(ATOM.background, "#21252b");
  assert.equal(setColor(ATOM, "ansi3", "#010203").ansi[3], "#010203");
  const b = setColor(ATOM, "border", "#ffffff0e");
  assert.equal(b.colors.border, "#ffffff0e");
  assert.equal("colors" in resetColor(b, "border"), false);
});
test("applyMain", () => {
  const withEdits = { ...ATOM, colors: { border: "#111111", accent: "#222222" } };
  const m = applyMain(withEdits, { background: "#000000", foreground: "#ffffff", accent: "#000080" });
  assert.equal(m.cursor, "#ffffff");
  assert.equal(m.selection, mix("#000000", "#000080", SELECTION_MIX));
  assert.deepEqual(m.colors, { accent: "#000080", accent_foreground: "#ffffff" });
  assert.deepEqual(m.ansi, ATOM.ansi);
  assert.equal(overrideCount(withEdits), 1);
  assert.equal(overrideCount(m), 0);
});
test("fromColors copies a built-in exactly", () => {
  const colors = { background: "#101010", foreground: "#eeeeee", selection: "#333333", border: "#ffffff0e", working: "#00ff00", other: "#123456" };
  ANSI.forEach((k, i) => (colors[k] = ATOM.ansi[i]));
  const f = fromColors(colors);
  assert.equal(f.background, "#101010");
  assert.deepEqual(f.ansi, ATOM.ansi);
  assert.deepEqual(f.colors, { border: "#ffffff0e", working: "#00ff00" });
  assert.equal("cursor" in f, false);
});
test("rows", () => {
  const colors = { accent: "#61afef", border: "#3e4451" };
  const main = rows(ATOM, colors, "main");
  assert.deepEqual(main.map((r) => [r.key, r.value]), [["background", "#21252b"], ["foreground", "#abb2bf"], ["accent", "#61afef"]]);
  const all = rows(setColor(ATOM, "border", "#000000"), colors, "all");
  assert.deepEqual(all.find((r) => r.key === "border"), { group: "Panels", key: "border", value: "#000000", override: true, alpha: true });
  assert.equal(all.find((r) => r.key === "ansi1").value, ATOM.ansi[1]);
  assert.equal(all.find((r) => r.key === "background").alpha, false);
  assert.equal(rows(null, { background: "#101010" }, "main")[0].value, "#101010");
});
test("hsvToHex and hexToHsv", () => {
  assert.equal(hsvToHex(0, 1, 1), "#ff0000");
  assert.equal(hsvToHex(240, 1, 1), "#0000ff");
  assert.equal(hsvToHex(200, 0, 0.5), "#808080");
  assert.equal(hsvToHex(-120, 1, 1), "#0000ff");
  assert.equal(hsvToHex(0, 5, 5), "#ff0000");
  assert.deepEqual(hexToHsv("#00ff00"), { h: 120, s: 1, v: 1 });
  assert.deepEqual(hexToHsv("#000000"), { h: 0, s: 0, v: 0 });
  for (const bad of ["", "#fff", "ff0000", "#gg0000", "#ff00000", "#ff000080", null, undefined, 5]) assert.equal(hexToHsv(bad), null);
  for (let r = 0; r < 256; r += 51) for (let g = 0; g < 256; g += 51) for (let b = 0; b < 256; b += 51) {
    const hex = "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
    const c = hexToHsv(hex);
    assert.equal(hsvToHex(c.h, c.s, c.v), hex);
  }
});
test("swatchColors", () => {
  const entries = [{ background: { color: "#112233" }, badge: { color: "#AABBCC" } }, { background: { color: "#aabbcc" }, badge: { color: "nope" } }, { background: { color: "#FF0000" }, badge: {} }];
  assert.deepEqual(swatchColors(entries, ["#ff0000", "#00FF00", "#00ff00"]), ["#112233", "#aabbcc", "#ff0000", "#00ff00"]);
  const fixed = ["#ff0000", "#00ff00", "#0000ff"];
  const many = Array.from({ length: 12 }, (_, i) => ({ background: { color: `#1000${String(i).padStart(2, "0")}` }, badge: {} }));
  const out = swatchColors(many, fixed, 8);
  assert.equal(out.length, 8);
  assert.deepEqual(out.slice(5), fixed);
  assert.deepEqual(swatchColors(many, fixed, 2), fixed);
  assert.deepEqual(swatchColors([null, {}, { background: "#123456", badge: null }], ["#010203"]), ["#010203"]);
});
const LABELS = ["prompt", "prompt hover", "shell entry", "memory", "selection", "text", "dim text", "memory marker", "shell border", "input border", "diff added", "diff removed", "diff add dim", "diff del dim", "diff add word", "diff del word"];
test("rows: the Claude Code group", () => {
  assert.equal(rows(ATOM, {}, "main").some((r) => r.group === "Claude Code"), false);
  const all = rows(ATOM, {}, "all");
  assert.equal(all.at(-1).group, "Claude Code");
  const cl = all.filter((r) => r.group === "Claude Code");
  assert.equal(cl.length, 16);
  assert.deepEqual(cl.map((r) => r.label), LABELS);
  assert.deepEqual(cl.map((r) => r.key), CLAUDE.map((c) => "claude_" + c.key));
  assert.ok(cl.every((r) => r.alpha === false && r.value === "" && r.override === false));
  const set = rows(setColor(ATOM, "claude_promptBorder", "#112233"), {}, "all").find((r) => r.key === "claude_promptBorder");
  assert.deepEqual([set.label, set.value, set.override, set.alpha], ["input border", "#112233", true, false]);
});
test("setColor and resetColor with a Claude key", () => {
  const f = setColor(ATOM, "claude_text", "#ABCDEF");
  assert.equal(f.colors.claude_text, "#abcdef");
  assert.equal(ATOM.colors, undefined);
  assert.equal(resetColor(f, "claude_text").colors, undefined);
  const g = resetColor(setColor(f, "border", "#111111"), "claude_text");
  assert.deepEqual(g.colors, { border: "#111111" });
});
test("applyMain keeps Claude colors, overrideCount ignores them", () => {
  const f = { ...ATOM, colors: { claude_text: "#abcdef", border: "#111111", accent: "#222222" } };
  const m = applyMain(f, { background: "#000000", foreground: "#ffffff", accent: "#000080" });
  assert.deepEqual(m.colors, { claude_text: "#abcdef", accent: "#000080", accent_foreground: "#ffffff" });
  assert.equal(overrideCount(f), 1);
  assert.equal(overrideCount(m), 0);
});
test("claudeTheme", () => {
  assert.deepEqual(claudeTheme(null, false), { name: "Herdr", base: "dark", overrides: {} });
  assert.deepEqual(claudeTheme(ATOM, true), { name: "Herdr", base: "light", overrides: {} });
  const f = { ...ATOM, colors: { claude_diffAdded: "#003300", claude_promptBorder: "#445566", claude_text: "#abcdef", claude_selectionBg: "#11223344", claude_memoryBackgroundColor: "red", border: "#111111" } };
  const t = claudeTheme(f, false);
  assert.equal(t.name, "Herdr");
  assert.equal(t.base, "dark");
  assert.deepEqual(t.overrides, { text: "#abcdef", promptBorder: "#445566", diffAdded: "#003300" });
  assert.deepEqual(Object.keys(t.overrides), ["text", "promptBorder", "diffAdded"]);
  assert.equal(claudeTheme(f, true).base, "light");
});

test("terminal look: values, typed numbers, edits", () => {
  const root = { id: "root", terminal_padding: [14, 12], font_weight: 400, terminal_opacity: 0.800000011920929 };
  assert.deepEqual(lookValues(root), { font_weight: "400", terminal_line_height: "", terminal_cell_width: "", pad_v: "14", pad_h: "12" });
  assert.deepEqual(lookValues({ terminal_padding: 6 }), { font_weight: "", terminal_line_height: "", terminal_cell_width: "", pad_v: "6", pad_h: "6" });
  assert.equal(lookNumber("font_weight", " 300 "), 300);
  assert.equal(lookNumber("font_weight", "350.5"), null);
  assert.equal(lookNumber("font_weight", "950"), null);
  assert.equal(lookNumber("terminal_line_height", "1.15"), 1.15);
  assert.equal(lookNumber("terminal_line_height", "3"), null);
  assert.equal(lookNumber("terminal_cell_width", ""), undefined);
  assert.equal(lookNumber("pad_v", "x"), null);
  const next = applyLookEdits(root, { font_weight: undefined, terminal_line_height: 1.1, pad_h: 20, window_blur: true });
  assert.deepEqual(next, { id: "root", terminal_padding: [14, 20], terminal_opacity: 0.800000011920929, terminal_line_height: 1.1, window_blur: true });
  assert.deepEqual(root.terminal_padding, [14, 12]); // the input stays as it was
  assert.deepEqual(applyLookEdits(next, { window_blur: false, pad_v: undefined }).terminal_padding, [0, 20]);
  assert.equal("window_blur" in applyLookEdits(next, { window_blur: false }), false);
  assert.equal("terminal_padding" in applyLookEdits(next, { pad_v: undefined, pad_h: undefined }), false);
});

test("foldClicks keeps the look clicks and reports the others", () => {
  const tree = { id: "root", children: [{ id: "a", size: { px: 1 } }] };
  const { tree: out, skipped } = foldClicks(tree, { nodes: { a: { size: { px: 9 }, odd: 1 } }, font_weight: 300, file: {} });
  assert.equal(out.children[0].size.px, 9);
  assert.equal(out.font_weight, 300);
  assert.deepEqual(skipped, ["a.odd"]);
  assert.deepEqual(foldClicks(tree, null), { tree, skipped: [] });
});
