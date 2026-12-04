// The diagram view of the Herdr agent board (bead ss-3in.27). diagram.js lays out the boxes in character cells;
// this file draws the rows as monospace text. renderDiagram(model, ctx) is called by renderBoard when ctx.view.mode === 'diagram'.
//
// Cell width: Menlo advance 1233 / 2048 em (hmtx of /System/Library/Fonts/Menlo.ttc, every glyph the same) at 12 px = 7.2246 px.
// gpui-kit.d.ts has no text-measure call, so the width comes from the font file, not from the API.
// Motion (bead ss-3in.43): no cell is drawn twice. layers() splits a row into three kinds of text: the base (non-live cells, the
// live cells are spaces), `unlit` (live cells off in this frame, lines' color) and `lit` (live cells on, pulse color).
// The last two are absolutely placed at column 0 with .frames(4 strings, 125 ms): every view shares one clock, so they switch together.
// Every layer holds a space where another layer holds a glyph, so a misaligned layer can never double a glyph.
// Motion off (ctx.motion === false): the still diagram, every live cell lit, one layer.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { diagram, layers } from "./diagram.js";
import { PALETTE, FONT_SIZE, DEFAULT_FONT, termColor } from "./term-style.js";

const FRAME_MS = 125;

const col = termColor; // the plugin color of a key (register.tsx:38); a "#rrggbb" lane color stays
const base = (p) => (p || "").split("/").filter(Boolean).pop() || "";
const meta = (row) => [row.model, row.right].filter((x) => x).join(" · ");

// A card's flat rows (depth 0 is the head) -> the node tree. Lane color and the live flag come from the rows.
function cardNode(card) {
  const toNode = (r) => ({ label: r.name, glyph: r.glyph, color: r.colorKey, meta: meta(r), isLive: r.kind === "working", edge: card.edgeKey, kids: [] });
  const head = { ...toNode(card.rows[0]), ...(card.heading ? { title: card.heading.text } : {}) };
  const stack = [head];
  for (const r of card.rows.slice(1)) {
    const n = toNode(r);
    stack.length = Math.min(stack.length, r.depth); // the parent of depth d is the last node of depth d - 1
    stack[stack.length - 1].kids.push(n);
    stack[r.depth] = n;
  }
  return head;
}

// The root of a session: main, then one child per card.
export function sessionTree(block) {
  const m = block.main;
  return { label: "main", glyph: m.glyph, color: m.colorKey, meta: meta(m), isLive: false, kids: block.cards.map(cardNode) };
}

const NB = "\u00a0"; // a no-break space keeps its width in a nowrap text where a plain space might collapse
const nb = (s) => s.replace(/ /g, NB);
// Each run is exactly as wide as its cells, as in the list view: a run of natural width rounds its own width, and the
// rounding of 3 to 5 runs in one row moved its right border off the box corner (ss-3in.42, owner: "the borders don't end").
// F: the board font (term-style.js sizedFont): family, cell px, line px, size px.
const text = (s, color, F) => div().flex_none().w(s.length * F.cell).font_family(F.family).text_size(F.size).line_height(F.line / F.size).whitespace_nowrap().text_color(color).child(nb(s));
const layer = (strs, color, F) => div().absolute().top(0).left(0).font_family(F.family).text_size(F.size).line_height(F.line / F.size).whitespace_nowrap().text_color(color).frames(strs.map(nb), FRAME_MS);

// -> { rows: [element], isCut }
export function diagramRows(root, cells, motion, F = DEFAULT_FONT) {
  const paint = (runs) => h_flex().h(F.line).children(runs.map((r) => text(r.text, col(r.color), F)));
  if (!motion) {
    const still = diagram(root, cells, undefined, "muted", "working");
    return { rows: still.rows.map(paint), isCut: still.isCut };
  }
  const d = layers(root, cells, "muted", "working");
  const rows = d.rows.map((r) => (r.hasLive
    ? paint(r.base).relative().child(layer(r.unlit, PALETTE.muted, F)).child(layer(r.lit, PALETTE.working, F))
    : paint(r.base)));
  return { rows, isCut: d.isCut };
}

// cells: the column count of the list view (list-view.js renderBoard), so both views fill the same width inside the board.
export function renderDiagram(model, ctx, cells) {
  const F = { size: FONT_SIZE, ...(ctx.font || DEFAULT_FONT) };
  const head = (s) => [[s.space_name, s.tab_name].filter(Boolean).join(" / "), base(s.cwd)].filter(Boolean).join(" · ");
  const sessions = model.spaces.flatMap((g) => g.sessions);
  return v_flex().flex_1().min_h(0).bg(PALETTE.bg).pb(12).gap(10).overflow_y_scrollbar().mode("always")
    .children(sessions.map((b) => {
      const d = diagramRows(sessionTree(b), cells, ctx.motion, F);
      return v_flex().id(`diagram-${b.session.terminal}`).gap(4)
        .child(div().truncate().text_size(F.size).text_color(PALETTE.muted).child(head(b.session)))
        .child(v_flex().overflow_x_scroll().children(d.rows))
        .when(d.isCut, (el) => el.child(div().text_size(F.size).text_color(PALETTE.muted).child("wider than the pane: drag it wider")));
    }));
}
