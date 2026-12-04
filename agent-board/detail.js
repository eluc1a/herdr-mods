// The detail of one board row (bead ss-3in.26), ported from the /board plugin (register.tsx:565-579). Pure: no Herdr imports, so plain node runs it.
// detailRows(row, now) turns a Row of view.js into the lines under it. detail-view.js draws them.
//   row  { id, kind, colorKey, cache, raw }   raw = the adapted record (model, route, tokens, cached, tools, fails, start, reportWords, last[])
//   line { key, head, value, colorKey, tail }  colorKey is a theme() key. tail is "" or the "m:ss ago" that stays visible when the value is cut.
// A value the record does not have draws no line: never a fake value.
import { formatClock } from './logic.js';

export const LONG_WORDS = 100; // a report above this many words is long (R:20)
export const LAST_CALLS = 5; // the detail shows the last 5 calls (R:21)

// 1234 -> "1.2k", 40000 -> "40k", 1500000 -> "1.5M" (R:77-78).
export const kilo = (n) => (n < 1000 ? String(n) : n < 10000 ? `${(n / 1000).toFixed(1)}k` : n < 999500 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1)}M`);

// The open list after a click on the name of row id: the id leaves the list when it is in it, else it joins.
export const toggleOpen = (list, id) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

const ago = (now, at) => `${formatClock(now - at)} ago`;

export function detailRows(row, now) {
  const r = row.raw || {};
  const line = (key, head, value, colorKey = 'foreground', tail = '') => ({ key, head, value, colorKey, tail });
  const out = [];
  if (r.model) out.push(line('model', 'model', r.route ? `${r.model} · ${r.route}` : r.model)); // the route text is shown as the data lane gives it
  out.push(line('tokens', 'tokens', (r.tokens || 0) + (r.cached || 0) > 0 ? `${kilo(r.tokens || 0)} + ${kilo(r.cached || 0)} cached` : '—'));
  // A failed tool does not make the agent failed: only this line turns red.
  out.push(line('tools', 'tools', `${r.tools || 0}${r.fails > 0 ? `  ✗${r.fails}` : ''}`, r.fails > 0 ? 'ansi1' : 'foreground'));
  // The row look decided the color: an idle row under the soon limit (or cold) has colorKey blocked.
  if (row.cache) out.push(line('cache', 'cache', row.cache, row.kind === 'idle' && row.colorKey === 'blocked' ? 'blocked' : 'foreground'));
  if (typeof r.start === 'number') out.push(line('started', 'started', ago(now, r.start)));
  // Only a subagent has a report. The main row never does.
  if (typeof r.reportWords === 'number' && !String(row.id).startsWith('main:')) {
    out.push(line('report', 'report', r.reportWords === 0 ? 'none' : `${r.reportWords} words${r.reportWords > LONG_WORDS ? ' · long' : ''}`));
  }
  (r.last || []).slice(-LAST_CALLS).forEach((c, i) => {
    out.push(line(`last-${i}`, i === 0 ? 'last' : '', c.isError ? `${c.label}  ✗` : c.label, c.isError ? 'ansi1' : 'foreground', typeof c.start === 'number' ? ago(now, c.start) : ''));
  });
  return out;
}
