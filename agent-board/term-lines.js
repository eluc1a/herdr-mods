// The text lines of the Herdr agent board list view (bead ss-3in.42). A port of the /board plugin render, line for line:
// ~/.claude/plugins/cache/claude-mods/agent-board/0.3.1/hooks/register.tsx:446-857. Pure: no Herdr imports, so plain node runs it.
// boardLines(model, { cols, now, motion }) -> { head, body, foot }, each an array of lines.
//   line = { runs: [{ t, c, spin?, name?, inv?, bold? }], target? }   t = text, c = "#rrggbb", spin = a glyph that turns,
//   name = a click opens the row detail, inv = the terminal's inverse (list-view.js swaps c and the background), bold = bold text
//   target = { kind: 'main' | 'row' | 'card' | 'other', id, terminal, row } for the click that focuses the terminal.
// The only difference from the plugin: no hot key text (`0: `, `1: `), so KEY_W is 0 (owner: "don't include hot keys.").
import { PALETTE as C, termColor } from "./term-style.js";
import { detailRows } from "./detail.js";
import { laneCells } from "./view.js";
import { formatClock, statusInfo } from "./logic.js";
import { FOOTER_TEXT } from "./view.js";

export const FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"; // register.tsx:34
export const FRAME_MS = 125; // register.tsx:32
export const FLASH_MS = 1000; // register.tsx:33
const MODEL_W = 11; // :27
const RIGHT_W = 7; // :28
const LANE_MIN = 6; // :31

const fit = (v, w) => (v.length <= w ? v : `${v.slice(0, Math.max(0, w - 1))}…`); // diagram.ts:29
const run = (t, c, x) => ({ t, c, ...x });
const line = (runs, target) => ({ runs, ...(target ? { target } : {}) });

const KIND_COLOR = { working: C.working, idle: C.muted, failed: C.failed, done: C.done }; // register.tsx:762

export function boardLines(model, { cols, now, motion }) {
  const width = cols;
  const inner = width - 4; // register.tsx:481
  const head = [];
  const body = [];
  const foot = [];
  const glyphOf = (r) => (r.kind === "working" && motion ? FRAMES[Math.floor(now / FRAME_MS) % FRAMES.length] : r.glyph);
  const spinOf = (r) => r.kind === "working" && motion;
  const col = (r) => termColor(r.colorKey);
  // A failed call or a subagent's turn end flashes the glyph (inverse, bold) and the right text (inverse) of its row (register.tsx:590-611).
  const flashOf = (r) => motion && r.raw?.flashAt != null && now - r.raw.flashAt < FLASH_MS;
  const glyphRun = (r) => run(glyphOf(r), col(r), { spin: spinOf(r), ...(flashOf(r) ? { inv: true, bold: true } : {}) });
  const rightRun = (r) => run(fit(r.right, RIGHT_W).padStart(RIGHT_W), col(r), flashOf(r) ? { inv: true } : {});

  // summary (register.tsx:769-774)
  const { counts, isEmpty } = model.summary;
  head.push(line(isEmpty ? [run("no subagents yet", C.muted)] : counts.map((c, i) => run(`${i > 0 ? " · " : ""}${c.n} ${c.kind}`, KIND_COLOR[c.kind]))));

  // The lines under a row's name: the note, then the open detail (register.tsx:520-580).
  const under = (row, cont, edge, target) => {
    const isCard = edge !== undefined;
    const w = isCard ? inner : width;
    const cut = (t, n) => (isCard ? fit(t, n).padEnd(n) : fit(t, n));
    const wrap = (text, color) => line(isCard ? [run("│ ", edge), run(text, color), run(" │", edge)] : [run(text, color)], target);
    const out = [];
    const n = row.note;
    if (n) {
      const text = n.wait == null ? n.text : `${fit(n.text, w - cont.length - 7 - n.wait.length)} · ${n.wait}`;
      out.push(wrap(cut(`${cont}  └ ${text}`, w), termColor(n.colorKey)));
    }
    if (row.isOpen) {
      for (const d of detailRows(row, now)) {
        const lead = `${cont}    ${d.head.padEnd(8)}`;
        const tail = d.tail ? `  ${d.tail}` : "";
        const color = d.colorKey === "foreground" ? C.text : termColor(d.colorKey);
        out.push(line(isCard
          ? [run("│ ", edge), run(lead, C.muted), run(`${cut(d.value, w - lead.length - tail.length)}${tail}`, color), run(" │", edge)]
          : [run(lead, C.muted), run(`${cut(d.value, w - lead.length - tail.length)}${tail}`, color)], target));
      }
    }
    return out;
  };

  const sessions = model.spaces.flatMap((g) => g.sessions);
  const others = model.spaces.flatMap((g) => g.others);
  const many = sessions.length + others.length > 1; // only then a heading says which session a block is

  sessions.forEach((b, si) => {
    const terminal = b.session.terminal;
    if (many) {
      if (si > 0) body.push(line([run(" ", C.muted)]));
      body.push(line([run(fit([b.session.space_name, b.session.tab_name].filter(Boolean).join(" / ") || b.session.name || "session", width), C.muted)]));
    }
    // main row (register.tsx:704-718)
    const m = b.main;
    const mt = { kind: "main", id: m.id, terminal, row: m };
    const mpad = Math.max(1, width - 9 - m.model.length - RIGHT_W);
    body.push(line([
      glyphRun(m), run(" ", C.muted), run("main", col(m), { name: true }),
      run(`   ${m.model}${" ".repeat(mpad)}`, C.muted), rightRun(m),
    ], mt));
    body.push(...under(m, "", undefined, mt));
    b.notes.forEach((x) => body.push(line([run(fit(x, width), C.muted)])));
    if (b.cards.length > 0) body.push(line([run(" ", C.muted)]));

    // the lanes start in one column, past the model of the deepest agent (register.tsx:483-487)
    const rows = b.cards.flatMap((c) => c.rows);
    const deepest = Math.max(0, ...rows.map((r) => r.depth));
    const laneX = (deepest === 0 ? 0 : 2 + 2 * deepest) + 2 + MODEL_W + 1;
    const laneW = inner - laneX >= LANE_MIN ? inner - laneX : 0;

    // one row of a card: name line, model and lane line, then the lines under (register.tsx:586-628)
    const rowLines = (r, edgeKey) => {
      const edge = termColor(edgeKey);
      const target = { kind: "row", id: r.id, terminal, row: r };
      const mark = r.mark;
      const nameW = Math.max(4, inner - r.pad.length - 2 - mark.length - 1 - RIGHT_W);
      const name = fit(r.name, nameW);
      const lead = fit(`${r.cont}  ${fit(r.model, MODEL_W)}`, inner);
      const bar = laneW > 0 ? (r.run && b.axis ? laneCells(r.run.from, r.run.to, b.axis.t0, b.axis.t1, laneW) : " ".repeat(laneW)) : "";
      return [
        line([
          run("│ ", edge), run(r.pad, C.muted), glyphRun(r), run(" ", C.muted),
          ...(mark ? [run(mark, C.soon)] : []), run(name, col(r), { name: true }), run(" ".repeat(nameW - name.length + 1), C.muted),
          rightRun(r), run(" │", edge),
        ], target),
        line([run("│ ", edge), run(lead.padEnd(laneW > 0 ? laneX : inner), C.muted), ...(laneW > 0 ? [run(bar, col(r))] : []), run(" │", edge)], target),
        ...under(r, r.cont, edge, target),
      ];
    };

    // a card (register.tsx:629-686)
    b.cards.forEach((card) => {
      const edge = termColor(card.edgeKey);
      if (card.heading) body.push(line([run(fit(card.heading.text, width), termColor(card.heading.colorKey))]));
      const ct = { kind: "card", id: card.id, terminal, row: card.rows[0] };
      const what = card.what.map((x) => ` · ${x}`).join("");
      const extra = fit(what, Math.max(0, width - 6 - card.state.length));
      body.push(line([
        run("╭─ ", edge), run(card.state, termColor(card.colorKey), { name: true }), run(extra, C.muted),
        run(` ${"─".repeat(Math.max(1, width - 5 - card.state.length - extra.length))}╮`, edge),
      ], ct));
      const [top, ...kids] = card.rows;
      body.push(...rowLines(top, card.edgeKey));
      if (card.gap) body.push(line([run(`│ ${" ".repeat(inner)} │`, edge)], ct));
      kids.forEach((r) => body.push(...rowLines(r, card.edgeKey)));
      body.push(line([run(`╰${"─".repeat(width - 2)}╯`, edge)], ct));
    });
  });

  // A Herdr agent that is not Claude Code: one line, the plugin has no such row.
  others.forEach((a) => {
    const st = statusInfo(a.status);
    const c = termColor(st.color);
    const text = fit(`${st.word} ${a.app || ""} ${[a.space_name, a.tab_name].filter(Boolean).join(" / ")}`, width - 2 - RIGHT_W - 1);
    body.push(line([
      run(st.glyph, c, { spin: motion && a.status === "working" }), run(" ", C.muted), run(text.padEnd(width - 2 - RIGHT_W), c),
      run(formatClock(now - a.seenAt).padStart(RIGHT_W), c),
    ], { kind: "other", id: a.address, terminal: a.address, row: null }));
  });

  // notes above the buttons (register.tsx:795-809)
  const f = model.summary.footers;
  if (f.star) foot.push(line([run(FOOTER_TEXT.star, C.muted)]));
  if (f.skip) foot.push(line([run(FOOTER_TEXT.skip, C.soon)]));
  if (f.quiet) foot.push(line([run(FOOTER_TEXT.quiet, C.soon)]));
  return { head, body, foot };
}

export const lineText = (l) => l.runs.map((r) => r.t).join("");

// ms until the first flash on the board ends, or null: the board redraws then (the plugin animates while a row flashes, register.tsx:276).
export function flashLeft(model, now) {
  const rows = model.spaces.flatMap((g) => g.sessions).flatMap((b) => [b.main, ...b.cards.flatMap((c) => c.rows)]);
  const left = rows.map((r) => (r.raw?.flashAt ?? -Infinity) + FLASH_MS - now).filter((x) => x > 0);
  return left.length ? Math.min(...left) : null;
}
