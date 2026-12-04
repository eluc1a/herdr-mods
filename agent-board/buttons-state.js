// Pure state of the board buttons and the font panel. No Herdr imports, so node tests load it.
// The stored hide done: the id list of the press (view.js doneTreeIds), else off. The old stored `true` hid every row that
// finished later too ("the completed beads get cleared automatically", owner check 2), so it reads as off.
export const hideDoneOf = (x) => (Array.isArray(x) ? x : false);
// The terminal the owner is in: the focused one, as handoff finds it (buttons.js). A mod pane (the board itself) has no
// terminal, so the last one stays.
export const hereOf = (prev, focusedTerminal) => focusedTerminal || prev || null;
// "This terminal": only the session or Herdr agent of that terminal.
export const scopeData = (data, terminal) => ({
  sessions: data.sessions.filter((s) => s.agent.address === terminal),
  others: data.others.filter((a) => a.address === terminal),
});
// The search field of the font list: a case-insensitive part of the family name; empty text keeps every font.
export const fontMatch = (list, query) => {
  const q = String(query ?? "").trim().toLowerCase();
  return q ? list.filter((f) => f.family.toLowerCase().includes(q)) : list;
};
// The font list order: the current family first, the rest as measured.
export const currentFirst = (list, family) => [...list.filter((f) => f.family === family), ...list.filter((f) => f.family !== family)];
export const pastVisible = (model) => (model?.summary?.pastCount ?? 0) > 0;
// px of a font panel button: its longest label in cells, 8 px padding each side, the 1 px border each side.
export const buttonWidth = (labels, cell) => Math.ceil(Math.max(...labels.map((l) => l.length)) * cell) + 18;
export const pastText = (model) => `${model.summary.pastCount} from before /clear`;
// Clear done works per terminal in the data (clearEnded marks ended agents only), so ask every session terminal.
export const sessionTerminals = (model) => model.spaces.flatMap((g) => g.sessions.map((b) => b.session.terminal));

// handoff: the plugin runs `/relay now` in its own session (register.tsx:835-839). The board shows every session, so it sends to
// the focused terminal when that is a board session, else to the only session. null: no clear target.
export const handoffTarget = (model, focusedTerminal) => {
  const all = sessionTerminals(model).filter(Boolean);
  return all.includes(focusedTerminal) ? focusedTerminal : all.length === 1 ? all[0] : null;
};
// `hc send <t> <text>` pastes the text into terminal t and presses Enter. It waits while a person types and refuses a program
// that is blocked (an open dialog would take the text as its answer). herdr.d.ts: hc(args); `hc send --help`.
export const handoffArgs = (terminal) => ["send", terminal, "/relay now"];
// What a failed `hc send` says: hc writes {"error":{"message":...}} to stderr (exit 3: no such terminal).
export const handoffError = (r) => {
  const text = (r.stderr || r.stdout || "").trim();
  try { return JSON.parse(text).error.message ?? text; } catch { return text || `hc send exit ${r.code}`; }
};
