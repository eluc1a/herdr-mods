// Pure network and config logic for the net-badge mod. No herdr import.

// The badge is large text in the top-right of each pane, like an iTerm badge. The terminal draws
// over it, so at terminal_opacity 0.8 only about 20% of it shows through.
// color: "#rrggbb", or "" for the theme foreground. opacity: 0..1, on top of that.
export const BADGE = { size: 64, font: "", color: "", opacity: 1 };
export const BADGE_SIZE = [8, 200];
export const FONT_DEFAULT = "UI font (default)";
export const FITS = ["cover", "contain"];
// Each pane draws its own background behind the terminal: the color, then the image over it.
// color / image: null when not set. image_opacity: 0..1, so the color can show through the image.
export const BACKGROUND = { color: null, image: null, fit: "cover", image_opacity: 1 };
export const NAME_MAX = 24;
// background: the pane frame's paint (inside each terminal pane); terminal_opacity: the root's.
// Herdr has one terminal_opacity for all panes, so it is one value of the config (terminal_opacity), not a profile field.
export const LOOK_KEYS = ["background", "terminal_opacity"];
// The default when the config sets no terminal opacity: with 1 the terminal covers the pane frame, so an image needs less.
export const IMAGE_OPACITY = 0.8;
const IMAGE_DIR = "mods/net-badge/backgrounds/";

const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const HEX = /^#[0-9a-fA-F]{6}$/;
const unit = (v) => typeof v === "number" && v >= 0 && v <= 1;

// "a.b.c.d" -> unsigned 32-bit number, else null.
export function ipToInt(ip) {
  if (typeof ip !== "string") return null;
  const p = ip.split(".");
  if (p.length !== 4 || !p.every((n) => /^\d{1,3}$/.test(n) && +n <= 255)) return null;
  return p.reduce((acc, n) => acc * 256 + +n, 0);
}

const intToIp = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join(".");
const maskOf = (bits) => (bits === 0 ? 0 : (0xffffffff - (2 ** (32 - bits) - 1)));
// Unsigned AND (JS bit operators are signed 32-bit).
const and = (a, b) => (a & b) >>> 0;

export function parseCidr(cidr) {
  if (typeof cidr !== "string") return null;
  const m = /^([\d.]+)\/(\d{1,2})$/.exec(cidr.trim());
  if (!m) return null;
  const base = ipToInt(m[1]), bits = +m[2];
  if (base === null || bits > 32) return null;
  return { base, bits };
}

export function inCidr(ip, cidr) {
  const n = ipToInt(ip), c = parseCidr(cidr);
  if (n === null || c === null) return false;
  const mask = maskOf(c.bits);
  return and(n, mask) === and(c.base, mask);
}

// "0xffffff00" or "255.255.255.0" -> 24; null when not a contiguous mask.
export function maskBits(mask) {
  const n = /^0x[0-9a-f]{8}$/i.test(mask ?? "") ? parseInt(mask.slice(2), 16) : ipToInt(mask);
  if (n === null) return null;
  for (let bits = 0; bits <= 32; bits++) if (maskOf(bits) === n) return bits;
  return null;
}

export function cidrOf(ip, bits) {
  const n = ipToInt(ip);
  if (n === null || !(bits >= 0 && bits <= 32)) return null;
  return `${intToIp(and(n, maskOf(bits)))}/${bits}`;
}

const field = (text, name) => new RegExp(`^\\s*${name}:\\s*(\\S+)`, "m").exec(text ?? "")?.[1] ?? null;

// `route -n get default` stdout.
export function parseRoute(text) {
  const gateway = field(text, "gateway");
  return { gateway: ipToInt(gateway) === null ? null : gateway, iface: field(text, "interface") };
}

// `ifconfig <iface>` stdout: the first IPv4 address and its mask.
export function parseIfconfig(text) {
  const m = /^\s*inet (\d+\.\d+\.\d+\.\d+) netmask (\S+)/m.exec(text ?? "");
  return m ? { ip: m[1], bits: maskBits(m[2]) } : { ip: null, bits: null };
}

// `scutil --nwi` stdout: the "Network interfaces:" line.
export function parseNwi(text) {
  const m = /^Network interfaces:(.*)$/m.exec(text ?? "");
  return m ? m[1].trim().split(/\s+/).filter(Boolean) : [];
}

export function readNet(route, ifconfig, nwi) {
  const r = parseRoute(route), i = parseIfconfig(ifconfig);
  // A VPN owns the default route and its interface shows no plain address: use the address of the physical network.
  if (i.ip === null) i.ip = /^\s*(?!utun)\w+ : flags.*\n\s*address\s*:\s*(\d+\.\d+\.\d+\.\d+)/m.exec(nwi ?? "")?.[1] ?? null;
  return { gateway: r.gateway, iface: r.iface, ip: i.ip, subnet: i.ip && i.bits !== null ? cidrOf(i.ip, i.bits) : null, ifaces: parseNwi(nwi) };
}

// Shell-style glob with "*" only; everything else is literal.
export function globMatch(pattern, name) {
  const re = "^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$";
  return new RegExp(re).test(name);
}

// A repo profile: match.repo is a name. matchKind keeps the kind while the editor's field is empty; isRepo needs a name.
export const matchKind = (e) => typeof e?.match?.repo === "string" ? "repo" : typeof e?.match?.vpn === "string" ? "vpn" : "ip";
export const isRepo = (e) => matchKind(e) === "repo" && e.match.repo.trim() !== "";
const isVpn = (e) => matchKind(e) === "vpn" && e.match.vpn !== "";

// A machine's IP against an entry: a plain IP must be that IP, a CIDR must hold it.
// A saved gateway does not count. VPN entries never match an IP.
export function matchesIp(entry, ip) {
  const m = entry?.match;
  if (!m || matchKind(entry) === "repo" || isVpn(entry) || !m.subnet || ipToInt(ip) === null) return false;
  return parseCidr(m.subnet) ? inCidr(ip, m.subnet) : ipToInt(m.subnet) === ipToInt(ip);
}

// This Mac: its VPN interfaces, or its IP.
export function matches(entry, net) {
  if (!net || !entry?.match || matchKind(entry) === "repo") return false;
  if (isVpn(entry)) return [net.iface, ...(net.ifaces ?? [])].some((i) => typeof i === "string" && globMatch(entry.match.vpn, i));
  return matchesIp(entry, net.ip);
}

// This Mac. A VPN sits over the physical network, so VPN entries are checked first; then list order.
export function entryFor(entries, net) {
  if (!net) return null;
  return entries.find((e) => isVpn(e) && matches(e, net)) ?? entries.find((e) => !isVpn(e) && matches(e, net)) ?? null;
}

// Another machine (an ssh target, a herdr-core machine): its IP only, in list order.
export const entryForIp = (entries, ip) => entries.find((e) => matchesIp(e, ip)) ?? null;

// The repo name of `git rev-parse --path-format=absolute --git-common-dir` stdout, else null.
// "/a/b/.git" -> "b"; a bare repo "/srv/tools.git" -> "tools"; a submodule "/a/.git/modules/lib" -> "lib".
export function repoNameOf(stdout) {
  const line = String(stdout ?? "").split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
  if (!line.startsWith("/")) return null;
  const path = line.replace(/\/+$/, "");
  const dir = path.endsWith("/.git") ? path.slice(0, -5) : path.replace(/\.git$/, "");
  return dir.slice(dir.lastIndexOf("/") + 1) || null;
}

// The answer of the git lookup: known false when git did not run (keep the old answer), else the repo name or null.
export const repoFromGit = (result) => result ? { known: true, name: result.code === 0 ? repoNameOf(result.stdout) : null } : { known: false, name: null };

// The pane cache of repo names. A record is { name, at }: at is the time of the last attempt.
// A record younger than ttl gives its name and needs no git call.
export const repoFresh = (record, now, ttl) => record && now - record.at < ttl ? { fresh: true, name: record.name } : { fresh: false };

// The new record after a git call. A failed call (known false) keeps the old name of the same key, else null.
export const repoRecord = (record, git, now) => ({ name: git.known ? git.name : record?.name ?? null, at: now });

// A pane's repo profile: the repo name, case ignored.
export const entryForRepo = (entries, name) =>
  typeof name === "string" && name !== "" ? entries.find((e) => isRepo(e) && e.match.repo.trim().toLowerCase() === name.toLowerCase()) ?? null : null;

export const hasRepoProfile = (entries) => entries.some(isRepo);

// The profile of a pane: its repo's, else its machine's (an ssh target or herdr-core machine: its IP; no target: this Mac).
export const entryForPane = (entries, pane) => entryForRepo(entries, pane.repo)
  ?? (pane.target ? (pane.target.ip ? entryForIp(entries, pane.target.ip) : null) : entryFor(entries, pane.net));

// The machine of a herdr-core terminal address ("vps/t1" -> "vps"); null for this Mac's ("t1").
export function machineOf(address) {
  const i = typeof address === "string" ? address.lastIndexOf("/") : -1;
  return i > 0 ? address.slice(0, i) : null;
}

// ssh options that take a value (man ssh), so the host is the first other argument.
const SSH_ARG = new Set("BbcDEeFIiJLlmOoPpQRSWw".split(""));

// The host of an ssh command line (["ssh", "-p", "22", "user01@vps", "ls"] -> "vps"), else null.
export function sshHost(argv) {
  if (!Array.isArray(argv) || !/(^|\/)ssh$/.test(String(argv[0] ?? ""))) return null;
  for (let i = 1; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a === "--") { i++; return argv[i] ? hostOf(String(argv[i])) : null; }
    if (a.startsWith("-") && a.length > 1) {
      const flags = a.slice(1);
      // "-p 22" takes the next argument; "-p22" and "-vp22" carry it.
      for (let j = 0; j < flags.length; j++) if (SSH_ARG.has(flags[j])) { if (j === flags.length - 1) i++; break; }
      continue;
    }
    return hostOf(a);
  }
  return null;
}

// "user@host" or "ssh://user@host:22" -> "host".
function hostOf(target) {
  let t = target.replace(/^ssh:\/\//, "");
  t = t.slice(t.lastIndexOf("@") + 1);
  if (t.startsWith("[")) return t.slice(1, t.indexOf("]")) || null;
  return t.replace(/:\d+$/, "") || null;
}

// The box an image is drawn in, inside a pane of w x h px, for an image of iw x ih px.
// cover: fills the pane and is cut off at its edges; contain: fits inside it. Centered.
export function imageBox(w, h, iw, ih, fit) {
  if (!(w > 0 && h > 0 && iw > 0 && ih > 0)) return null;
  const s = fit === "contain" ? Math.min(w / iw, h / ih) : Math.max(w / iw, h / ih);
  const bw = iw * s, bh = ih * s;
  return { w: bw, h: bh, left: (w - bw) / 2, top: (h - bh) / 2 };
}

// The terminal's line height is this many times its font size (design px). Evidence, 2026-11-10: in a
// full-height pane (55 rows) the window height allows a cellH in (16.80, 17.11] design px; 1.2 * 14 = 16.80.
// No other convention fits (ascent + descent gives 17.6). gpui rounds a probe's line height, so none measures it.
export const TERMINAL_LINE_HEIGHT = 1.2;
// Cell height / width, used only when the terminal font size is not known.
export const FALLBACK_RATIO = 2.4;

// The background of a pane below its header, all in design px. width: the pane's; rows, cols: its terminal's;
// pad: [vertical, horizontal]; cellH: the cell height (fontSize * TERMINAL_LINE_HEIGHT), or 0 when unknown. The terminal area is
// 2 * pad[0] + rows * cellH + rem, with an unknown remainder 0 <= rem < cellH, so the div (R) covers one more
// cellH, and the image is centred on the middle of h + cellH / 2. Cover fits R + cellH / 2 so it still covers [0, R].
export function backdrop(width, rows, cols, pad, cellH0, iw, ih, fit) {
  if (!(width > 0)) return null;
  const known = rows > 0 && cols > 0;
  const cellW = known ? (width - 2 * pad[1]) / cols : 0, cellH = !known ? 0 : cellH0 > 0 ? cellH0 : cellW * FALLBACK_RATIO;
  const h = known ? rows * cellH + 2 * pad[0] : width, R = h + cellH;
  const fitH = fit === "contain" ? h + cellH / 2 : R + cellH / 2;
  const b = imageBox(width, fitH, iw, ih, fit);
  const box = b && { ...b, top: (h + cellH / 2) / 2 - b.h / 2 };
  return { cellW, cellH, h, R, box };
}

const byName = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || (a < b ? -1 : a > b ? 1 : 0);

// The font dropdown rows: the default, the fonts in use, then all fonts. typed: the filter text (null: none).
export function fontOptions(all, used, typed) {
  const seen = new Set(), inUse = [];
  for (const f of used) {
    if (!f || seen.has(f.toLowerCase())) continue;
    seen.add(f.toLowerCase());
    inUse.push(f);
  }
  inUse.sort(byName);
  const rest = [...new Set(all)].filter((f) => !seen.has(f.toLowerCase())).sort(byName);
  const rows = [...inUse, ...rest].map((f) => ({ label: f, value: f }));
  const q = (typed ?? "").trim().toLowerCase();
  if (q) return rows.filter((o) => o.value.toLowerCase().includes(q));
  return [{ label: FONT_DEFAULT, value: "" }, ...rows];
}

// Move a list selection by delta, kept inside 0 .. count - 1 (-1 when the list is empty).
export const stepIndex = (index, delta, count) => count <= 0 ? -1 : Math.min(count - 1, Math.max(0, index + delta));

// Color picker math. h 0..360, s and v 0..1. Both give null or clamp, never throw.
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const byte = (n) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, "0");

export function hsvToHex(h, s, v) {
  s = clamp(s, 0, 1); v = clamp(v, 0, 1);
  const c = v * s, hp = (((h % 360) + 360) % 360) / 60, x = c * (1 - Math.abs((hp % 2) - 1)), m = v - c;
  const [r, g, b] = hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  return `#${byte((r + m) * 255)}${byte((g + m) * 255)}${byte((b + m) * 255)}`;
}

export function hexToHsv(hex) {
  if (typeof hex !== "string" || !HEX.test(hex)) return null;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d > 0) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max === 0 ? 0 : d / max, v: max };
}

// The swatches of the color popup: the valid colors of the other profiles (background, then badge), then the fixed set.
// max caps the total: the fixed set always stays whole, the colors of the other profiles are cut from the end.
export function swatchColors(entries, fixed, max = Infinity) {
  const seen = new Set(), out = [];
  const add = (c) => {
    const k = typeof c === "string" && HEX.test(c) ? c.toLowerCase() : null;
    if (k && !seen.has(k)) { seen.add(k); out.push(k); }
  };
  for (const e of entries) { add(e?.background?.color); add(e?.badge?.color); }
  for (const c of fixed) add(c);
  const keep = new Set(fixed.map((c) => String(c).toLowerCase()));
  let room = Math.max(max - out.filter((c) => keep.has(c)).length, 0);
  return out.filter((c) => keep.has(c) || room-- > 0);
}

export function entryFromNet(net) {
  const match = net && /^utun\d+$/.test(net.iface ?? "") ? { vpn: net.iface } : { subnet: net?.ip ?? "" };
  return { name: "", match, background: { ...BACKGROUND }, badge: { ...BADGE } };
}

export function entryFromRepo(name) {
  return { name: name.slice(0, NAME_MAX), match: { repo: name }, background: { ...BACKGROUND }, badge: { ...BADGE } };
}

export const describeMatch = (m) => typeof m.repo === "string" ? `repo ${m.repo}` : isVpn({ match: m }) ? `VPN ${m.vpn}`
  : !m.subnet ? "" : parseCidr(m.subnet) ? `network ${normalCidr(m.subnet)}` : `machine ${m.subnet}`;

// The background of an entry in the current form. Old forms: "#rrggbb", { image, fit }, null.
export function toBackground(bg) {
  if (bg === null || bg === undefined) return { ...BACKGROUND };
  if (typeof bg === "string") return { ...BACKGROUND, color: bg };
  if (!plain(bg)) return null;
  return { ...BACKGROUND, ...bg, color: bg.color || null, image: bg.image || null };
}

export const hasBackground = (e) => Boolean(e?.background?.color || e?.background?.image);

// "192.168.0.12/24" -> "192.168.0.0/24"; the text as typed when it is not a CIDR.
export function normalCidr(cidr) {
  const c = parseCidr(cidr);
  return c ? cidrOf(intToIp(c.base), c.bits) : cidr;
}

// null when valid, else the first problem. others: the other entries (for the unique name).
export function validateEntry(e, others) {
  const name = typeof e?.name === "string" ? e.name.trim() : "";
  if (!name) return "Type a badge text.";
  if (name.length > NAME_MAX) return `Use ${NAME_MAX} characters or fewer.`;
  if (others.some((o) => o.name.trim().toLowerCase() === name.toLowerCase())) return "A network with this name exists.";
  const m = plain(e.match) ? e.match : {};
  if (matchKind(e) === "repo") {
    const repo = m.repo.trim();
    if (!repo) return "Type a repo name.";
    if (repo.includes("/")) return "A repo name has no /.";
    if (others.some((o) => isRepo(o) && o.match.repo.trim().toLowerCase() === repo.toLowerCase())) return "A profile for this repo exists.";
  } else if (isVpn(e)) {
    if (!/^utun(\d+|\*)$/.test(m.vpn)) return "Write the VPN interface as utunN or utun*.";
  } else {
    if (!m.subnet) return "Give a local network or a VPN interface.";
    if (parseCidr(m.subnet) === null && ipToInt(m.subnet) === null) return "Type an IP address, for example 192.168.0.12.";
  }
  const bg = toBackground(e.background);
  if (bg === null) return "The background is a color, an image, or both.";
  if (bg.color !== null && !HEX.test(bg.color)) return "Use #rrggbb for the background color.";
  if (bg.image !== null) {
    const rest = typeof bg.image === "string" && bg.image.startsWith(IMAGE_DIR) ? bg.image.slice(IMAGE_DIR.length) : "";
    if (!rest || rest.includes("/") || rest.startsWith(".")) return "The image must be in mods/net-badge/backgrounds/.";
  }
  if (!FITS.includes(bg.fit)) return "Fit must be cover or contain.";
  if (!unit(bg.image_opacity)) return "Image opacity must be from 0 to 1.";
  const b = plain(e.badge) ? e.badge : {};
  if (b.size !== undefined && !(typeof b.size === "number" && b.size >= BADGE_SIZE[0] && b.size <= BADGE_SIZE[1])) return `Text size must be from ${BADGE_SIZE[0]} to ${BADGE_SIZE[1]} px.`;
  if (b.font !== undefined && typeof b.font !== "string") return "The font must be a name.";
  if (b.color !== undefined && b.color !== "" && !HEX.test(b.color)) return "Use #rrggbb for the badge color, or leave it empty.";
  if (b.opacity !== undefined && !unit(b.opacity)) return "Badge opacity must be from 0 to 1.";
  return null;
}

const normalize = (e) => ({
  name: e.name.trim(),
  match: matchKind(e) === "repo" ? { repo: e.match.repo.trim() } : e.match,
  background: toBackground(e.background),
  badge: { ...BADGE, ...(plain(e.badge) ? e.badge : {}) },
});

export const emptyConfig = () => ({ version: 1, terminal_opacity: null, networks: [] });

// The text of the terminal opacity field: null for an empty field (the default), the number, or undefined when it is not valid.
export function opacityFrom(text) {
  const s = String(text ?? "").trim();
  if (s === "") return null;
  const n = Number(s);
  return unit(n) ? n : undefined;
}

// text: the file, or null when it does not exist. null when the file is not valid.
export function parseConfig(text) {
  if (text === null) return emptyConfig();
  let o;
  try { o = JSON.parse(text); } catch { return null; }
  if (!plain(o) || !Array.isArray(o.networks)) return null;
  const out = [];
  for (const e of o.networks) {
    if (!plain(e) || validateEntry(e, out) !== null) return null;
    out.push(normalize(e));
  }
  let opacity = o.terminal_opacity;
  // An old file kept the value in each machine profile: the first valid one becomes the value of the config.
  if (opacity === undefined) opacity = o.networks.find((e) => !isRepo(e) && unit(e.opacity))?.opacity ?? null;
  if (opacity !== null && !unit(opacity)) return null;
  return { version: 1, terminal_opacity: opacity, networks: out };
}

// ---- live preview: the editor shares its draft, and the pane headers draw it before a save ----

// The editor renews the preview while the form is open. An older preview is from a closed editor.
export const PREVIEW_TTL_MS = 6000;

// preview: { index, entry, at } (index -1: a new profile). The entries with the draft in place,
// or the entries as they are when the preview is old or its draft is not valid.
export function withPreview(entries, preview, now) {
  if (!plain(preview) || !plain(preview.entry) || !(now - preview.at < PREVIEW_TTL_MS)) return entries;
  const i = preview.index;
  if (!Number.isInteger(i) || i >= entries.length) return entries;
  if (validateEntry(preview.entry, entries.filter((_e, j) => j !== i)) !== null) return entries;
  const e = normalize(preview.entry);
  return i < 0 ? [...entries, e] : entries.map((x, j) => (j === i ? e : x));
}

export const serialize = (cfg) => JSON.stringify(cfg, null, 2) + "\n";

// The look fields the layout root has now: only the keys it sets.
export function pickLook(root) {
  const pane = tabPane(root), look = {};
  if (pane && "background" in pane) look.background = pane.background;
  if (plain(root) && "terminal_opacity" in root) look.terminal_opacity = root.terminal_opacity;
  return look;
}

// The pane frame of the tab block ({ "tab": "active", "pane": {...} }), else null.
export function tabPane(node) {
  if (!plain(node)) return null;
  if (plain(node.content) && "tab" in node.content) return plain(node.content.pane) ? node.content.pane : null;
  for (const c of node.children ?? []) { const p = tabPane(c); if (p) return p; }
  return null;
}

// The layout look for this Mac's entry (null: no match). saved: the look recorded before the mod
// changed it. Each pane draws its own background now, so the pane frame keeps its saved paint;
// only terminal_opacity changes (below 1, the panes' backgrounds show through).
// opacity: the terminal opacity of the config (null: not set). It applies with any profile and with none.
// repoLooks: the config has a repo profile, whose pane may show through any pane, so the terminal is translucent too.
export function lookFor(entry, saved, repoLooks = false, opacity = null) {
  const look = { ...saved };
  if (opacity != null) look.terminal_opacity = opacity;
  else if (hasBackground(entry) || repoLooks) look.terminal_opacity = IMAGE_OPACITY;
  return look;
}

// A copy of root with exactly the look fields of look (fields not in look are removed).
export function applyLook(root, look) {
  const out = JSON.parse(JSON.stringify(root));
  delete out.terminal_opacity;
  if ("terminal_opacity" in look) out.terminal_opacity = look.terminal_opacity;
  const pane = tabPane(out);
  if (pane) { delete pane.background; if ("background" in look) pane.background = look.background; }
  return out;
}

// Numbers equal within 1e-4: Herdr writes terminal_opacity back as a 32-bit float.
const same = (a, b) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-4 : JSON.stringify(a) === JSON.stringify(b);
export function sameLook(root, look) {
  const a = pickLook(root), b = pickLook(applyLook(root, look));
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) => k in a && k in b && same(a[k], b[k]));
}

// Node fields a click in layouts/.state/<name>.json can set with the same shape as the layout file.
const NODE_CLICKS = ["size", "hidden", "active", "theme", "colors", "font", "font_size", "font_weight", "ui_font", "background", "window_blur", "terminal_opacity", "terminal_padding", "terminal_line_height", "terminal_cell_width", "terminal_scroll_speed"];

// layout.set replaces the tree and drops the clicks, so put them into the tree first.
// state: the parsed .state file (null: none). skipped: clicks that cannot be folded (do not call layout.set then).
export function foldClicks(tree, state) {
  if (!plain(state)) return { tree, skipped: [] };
  const out = JSON.parse(JSON.stringify(tree)), skipped = [];
  const byId = new Map();
  const walk = (n) => { if (!plain(n)) return; if (n.id) byId.set(n.id, n); (n.children ?? []).forEach(walk); };
  walk(out);
  for (const [id, fields] of Object.entries(plain(state.nodes) ? state.nodes : {})) {
    const node = byId.get(id);
    if (!node || !plain(fields)) continue; // a node the file no longer has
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

// What to do on a poll. root: the layout root now; saved: the recorded default look (null: none);
// lastKey: the key of the last look this copy applied or found.
// call: run layout.set with look; saved: the default to keep; key: remember it as lastKey.
export function plan(root, entry, saved, lastKey, repoLooks = false, opacity = null) {
  const base = saved ?? pickLook(root);
  const look = lookFor(entry, base, repoLooks, opacity);
  const own = repoLooks || opacity != null || hasBackground(entry);
  const key = JSON.stringify(look);
  const call = key !== lastKey && !sameLook(root, look);
  return { call, look, key, saved: own ? base : (entry ? saved : null) };
}
