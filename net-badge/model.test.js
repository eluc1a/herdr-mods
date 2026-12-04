import test from "node:test";
import assert from "node:assert/strict";
import {
  ipToInt, parseCidr, inCidr, maskBits, cidrOf, parseRoute, parseIfconfig, parseNwi, readNet,
  globMatch, matches, entryFor, entryFromNet, validateEntry, parseConfig, serialize, emptyConfig,
  pickLook, lookFor, applyLook, sameLook, describeMatch, foldClicks, plan, tabPane, IMAGE_OPACITY,
  matchesIp, entryForIp, machineOf, sshHost, imageBox, backdrop, FALLBACK_RATIO, toBackground, BACKGROUND, BADGE,
  fontOptions, stepIndex, FONT_DEFAULT, hexToHsv, hsvToHex, swatchColors,
  isRepo, matchKind, repoNameOf, entryForRepo, entryForPane, entryFromRepo, hasRepoProfile, repoFromGit,
  repoFresh, repoRecord, opacityFrom, withPreview, PREVIEW_TTL_MS,
} from "./model.js";

const ROUTE = `   route to: default
destination: default
       mask: default
    gateway: 192.168.0.1
  interface: en9
      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>
`;
const ROUTE_VPN = `   route to: default
destination: default
  interface: utun4
      flags: <UP,DONE,STATIC,PRCLONING,GLOBAL>
`;
const IFCONFIG = `en9: flags=8863<UP,BROADCAST,SMART,RUNNING,SIMPLEX,MULTICAST> mtu 1500
	inet6 fe80::81e:b0c1:fe89:e5d0%en9 prefixlen 64 secured scopeid 0xf
	inet 192.168.0.12 netmask 0xffffff00 broadcast 192.168.0.255
	status: active
`;
const NWI = `Network information

IPv4 network interface information
     utun4 : flags      : 0x5 (IPv4,DNS)
     en9 : flags      : 0x5 (IPv4,DNS)

   REACH : flags 0x00000002 (Reachable)

Network interfaces: utun4 en9 en0
`;

const HOME = { name: "HOME", match: { subnet: "192.168.0.0/24" }, background: { ...BACKGROUND, color: "#102030" }, badge: { ...BADGE, size: 12 } };
const VPN = { name: "VPN", match: { vpn: "utun*" }, background: { ...BACKGROUND }, badge: { ...BADGE, size: 12 } };
const IMG = "mods/net-badge/backgrounds/a.png";
const NET = { gateway: "192.168.0.1", iface: "en9", ip: "192.168.0.12", subnet: "192.168.0.0/24", ifaces: ["en9", "en0"] };

test("ipToInt and parseCidr", () => {
  assert.equal(ipToInt("0.0.0.0"), 0);
  assert.equal(ipToInt("255.255.255.255"), 0xffffffff);
  assert.equal(ipToInt("192.168.0.1"), 0xc0a80001);
  for (const v of ["", "1.2.3", "1.2.3.4.5", "256.1.1.1", "a.b.c.d", "01.2.3.4x", null]) assert.equal(ipToInt(v), null);
  assert.deepEqual(parseCidr("10.0.0.0/8"), { base: 0x0a000000, bits: 8 });
  assert.deepEqual(parseCidr("0.0.0.0/0"), { base: 0, bits: 0 });
  for (const v of ["10.0.0.0", "10.0.0.0/33", "10.0.0.0/-1", "10.0.0/8", "10.0.0.0/x"]) assert.equal(parseCidr(v), null);
});

test("inCidr", () => {
  assert.equal(inCidr("192.168.0.12", "192.168.0.0/24"), true);
  assert.equal(inCidr("192.168.1.12", "192.168.0.0/24"), false);
  assert.equal(inCidr("192.168.0.12", "192.168.0.99/24"), true); // host bits in the base are ignored
  assert.equal(inCidr("10.20.30.40", "10.0.0.0/8"), true);
  assert.equal(inCidr("8.8.8.8", "0.0.0.0/0"), true);
  assert.equal(inCidr("172.16.5.4", "172.16.5.4/32"), true);
  assert.equal(inCidr("172.16.5.5", "172.16.5.4/32"), false);
  assert.equal(inCidr("bad", "10.0.0.0/8"), false);
  assert.equal(inCidr("10.0.0.1", "bad"), false);
});

test("maskBits and cidrOf", () => {
  assert.equal(maskBits("0xffffff00"), 24);
  assert.equal(maskBits("0xfffff000"), 20);
  assert.equal(maskBits("255.255.0.0"), 16);
  assert.equal(maskBits("0xff00ff00"), null); // not contiguous
  assert.equal(maskBits("nope"), null);
  assert.equal(cidrOf("192.168.0.12", 24), "192.168.0.0/24");
  assert.equal(cidrOf("10.1.2.3", 8), "10.0.0.0/8");
  assert.equal(cidrOf("10.1.2.3", 32), "10.1.2.3/32");
  assert.equal(cidrOf("bad", 24), null);
});

test("parse command output", () => {
  assert.deepEqual(parseRoute(ROUTE), { gateway: "192.168.0.1", iface: "en9" });
  assert.deepEqual(parseRoute(ROUTE_VPN), { gateway: null, iface: "utun4" });
  assert.deepEqual(parseRoute("route: writing to routing socket: not in table\n"), { gateway: null, iface: null });
  assert.deepEqual(parseIfconfig(IFCONFIG), { ip: "192.168.0.12", bits: 24 });
  assert.deepEqual(parseIfconfig("en0: flags=8863<UP>\n\tstatus: inactive\n"), { ip: null, bits: null });
  assert.deepEqual(parseNwi(NWI), ["utun4", "en9", "en0"]);
  assert.deepEqual(parseNwi("No network connection\n"), []);
});

test("readNet", () => {
  assert.deepEqual(readNet(ROUTE, IFCONFIG, NWI), { gateway: "192.168.0.1", iface: "en9", ip: "192.168.0.12", subnet: "192.168.0.0/24", ifaces: ["utun4", "en9", "en0"] });
  assert.deepEqual(readNet(ROUTE_VPN, "", NWI), { gateway: null, iface: "utun4", ip: null, subnet: null, ifaces: ["utun4", "en9", "en0"] });
  assert.deepEqual(readNet("", "", ""), { gateway: null, iface: null, ip: null, subnet: null, ifaces: [] });
  // A VPN owns the default route: the IP comes from the first physical interface of scutil --nwi.
  const nwi = "IPv4 network interface information\n   utun0 : flags      : 0x5 (IPv4,DNS)\n           address    : 10.1.2.3\n     en8 : flags      : 0x5 (IPv4,DNS)\n           address    : 192.168.0.11\n\nNetwork interfaces: utun0 en8\n";
  assert.equal(readNet(ROUTE_VPN, "utun0: flags=8051<UP>\n\tinet 10.1.2.3 --> 28.30.0.0 netmask 0xff000000\n", nwi).ip, "192.168.0.11");
});

test("globMatch", () => {
  assert.equal(globMatch("utun*", "utun4"), true);
  assert.equal(globMatch("utun4", "utun4"), true);
  assert.equal(globMatch("utun4", "utun41"), false);
  assert.equal(globMatch("utun*", "en0"), false);
  assert.equal(globMatch("ut.n*", "utun4"), false); // the dot is literal
});

test("matches", () => {
  assert.equal(matches(HOME, NET), true);
  assert.equal(matches(HOME, { ...NET, gateway: "192.168.0.254" }), true); // the gateway does not count
  assert.equal(matches(HOME, { ...NET, ip: "10.0.0.5" }), false);
  assert.equal(matches({ ...HOME, match: { gateway: "192.168.0.1" } }, NET), false); // no local network, no match
  assert.equal(matches({ ...HOME, match: { gateway: "192.168.0.12", subnet: "192.168.0.12/24" } }, NET), true); // any address of the network works
  assert.equal(matches({ ...HOME, match: { subnet: "192.168.0.0/16" } }, NET), true);
  // A plain IP address: only that machine. Another machine on the same network does not match.
  assert.equal(matches({ ...HOME, match: { subnet: "192.168.0.12" } }, NET), true);
  assert.equal(matches({ ...HOME, match: { subnet: "192.168.0.19" } }, NET), false); // vps, on the same network
  assert.equal(matches({ ...HOME, match: { subnet: "192.168.1.12" } }, NET), false);
  assert.equal(matches({ ...HOME, match: { subnet: "192.168.0.12" } }, { ...NET, subnet: null }), true);
  assert.equal(matches({ ...HOME, match: {} }, NET), false); // an empty match never matches
  assert.equal(matches(HOME, null), false);
  assert.equal(matches(VPN, NET), false);
  assert.equal(matches(VPN, { ...NET, ifaces: ["utun4", "en9"] }), true);
  assert.equal(matches(VPN, { ...NET, iface: "utun7", ifaces: [] }), true); // default route on the tunnel
});

test("entryFor: VPN entries win, then list order", () => {
  const OFFICE = { ...HOME, name: "OFFICE", match: { subnet: "192.168.0.0/16" } };
  assert.equal(entryFor([HOME, OFFICE], NET).name, "HOME");
  assert.equal(entryFor([OFFICE, HOME], NET).name, "OFFICE");
  assert.equal(entryFor([HOME, VPN], { ...NET, ifaces: ["utun4"] }).name, "VPN");
  assert.equal(entryFor([HOME], { ...NET, ip: "10.0.0.5" }), null);
  assert.equal(entryFor([], NET), null);
  assert.equal(entryFor([HOME], null), null);
});

test("matchesIp and entryForIp: another machine by its IP", () => {
  const MYMAC = { ...HOME, name: "MYMAC", match: { subnet: "192.168.0.12" } };
  const VPS = { ...HOME, name: "VPS", match: { subnet: "192.168.0.19" } };
  assert.equal(matchesIp(VPS, "192.168.0.19"), true);
  assert.equal(matchesIp(VPS, "192.168.0.12"), false);
  assert.equal(matchesIp(HOME, "192.168.0.19"), true); // a CIDR holds it
  assert.equal(matchesIp(VPN, "192.168.0.19"), false); // VPN entries are about this Mac
  assert.equal(matchesIp(VPS, null), false);
  assert.equal(entryForIp([MYMAC, VPS], "192.168.0.19").name, "VPS");
  assert.equal(entryForIp([MYMAC, VPS], "192.168.0.12").name, "MYMAC");
  assert.equal(entryForIp([MYMAC, VPS], "10.0.0.1"), null);
  // This Mac on the same network still gets MYMAC, not VPS.
  assert.equal(entryFor([MYMAC, VPS], NET).name, "MYMAC");
  assert.equal(entryFor([VPS, MYMAC], NET).name, "MYMAC");
});

test("machineOf and sshHost", () => {
  assert.equal(machineOf("vps/t1"), "vps");
  assert.equal(machineOf("t9"), null);
  assert.equal(machineOf(null), null);
  assert.equal(sshHost(["ssh", "vps"]), "vps");
  assert.equal(sshHost(["/usr/bin/ssh", "user01@vps", "ls", "-l"]), "vps");
  assert.equal(sshHost(["ssh", "-p", "22", "-i", "~/.ssh/k", "vps"]), "vps");
  assert.equal(sshHost(["ssh", "-p22", "-vA", "vps"]), "vps");
  assert.equal(sshHost(["ssh", "-vp", "22", "vps"]), "vps");
  assert.equal(sshHost(["ssh", "ssh://u@vps.lan:2222"]), "vps.lan");
  assert.equal(sshHost(["ssh", "u@192.168.0.19"]), "192.168.0.19");
  assert.equal(sshHost(["ssh", "--", "vps"]), "vps");
  assert.equal(sshHost(["ssh"]), null);
  assert.equal(sshHost(["zsh", "-l"]), null);
  assert.equal(sshHost(["sshfs", "vps:/x"]), null);
  assert.equal(sshHost(null), null);
});

test("imageBox: cover and contain, centered", () => {
  assert.deepEqual(imageBox(100, 100, 200, 100, "cover"), { w: 200, h: 100, left: -50, top: 0 });
  assert.deepEqual(imageBox(100, 100, 200, 100, "contain"), { w: 100, h: 50, left: 0, top: 25 });
  assert.deepEqual(imageBox(100, 200, 100, 100, "cover"), { w: 200, h: 200, left: -50, top: 0 });
  assert.equal(imageBox(0, 100, 10, 10, "cover"), null);
  assert.equal(imageBox(100, 100, 0, 10, "cover"), null);
});

test("backdrop: the box is centred in the terminal area, remainder included", () => {
  // 100 px wide, 10 cols -> cellW 10; cellH 20; h = 10 * 20 = 200; R = 220; c = (200 + 10) / 2 = 105.
  const b = backdrop(100, 10, 10, [0, 0], 20, 100, 100, "cover");
  assert.deepEqual([b.cellW, b.cellH, b.h, b.R], [10, 20, 200, 220]);
  for (const [k, v] of Object.entries({ w: 230, h: 230, left: -65, top: -10 })) assert.ok(Math.abs(b.box[k] - v) < 1e-9, k);
  assert.ok(b.box.top <= 0 && b.box.top + b.box.h >= b.R, "cover covers [0, R]");
  assert.ok(Math.abs(b.box.top + b.box.h / 2 - 105) < 1e-9);
  const c = backdrop(100, 10, 10, [0, 0], 20, 100, 100, "contain");
  assert.deepEqual(c.box, { w: 100, h: 100, left: 0, top: 55 });
  // padding: 2 * pad[0] adds to h, 2 * pad[1] leaves the cols
  const p = backdrop(120, 10, 10, [5, 10], 20, 100, 100, "contain");
  assert.deepEqual([p.cellW, p.cellH, p.h], [10, 20, 210]);
  // cellH unknown: the fallback ratio times cellW
  assert.equal(backdrop(100, 10, 10, [0, 0], 0, 100, 100, "cover").cellH, 10 * FALLBACK_RATIO);
  // no terminal size yet: a square, no cell
  const n = backdrop(100, 0, 0, [0, 0], 20, 100, 100, "contain");
  assert.deepEqual([n.cellH, n.h, n.R], [0, 100, 100]);
  assert.equal(backdrop(0, 10, 10, [0, 0], 20, 1, 1, "cover"), null);
  assert.equal(backdrop(100, 10, 10, [0, 0], 2, 0, 0, "cover").box, null);
});

test("toBackground: the old forms still load", () => {
  assert.deepEqual(toBackground(null), BACKGROUND);
  assert.deepEqual(toBackground("#102030"), { ...BACKGROUND, color: "#102030" });
  assert.deepEqual(toBackground({ image: IMG, fit: "contain" }), { ...BACKGROUND, image: IMG, fit: "contain" });
  assert.deepEqual(toBackground({ color: "#102030", image: IMG, fit: "cover", image_opacity: 0.5 }), { color: "#102030", image: IMG, fit: "cover", image_opacity: 0.5 });
  assert.equal(toBackground(5), null);
});

test("entryFromNet", () => {
  const e = entryFromNet(NET);
  assert.deepEqual(e.match, { subnet: "192.168.0.12" });
  assert.equal(e.name, "");
  assert.deepEqual(e.background, BACKGROUND);
  assert.equal("opacity" in e, false); // the terminal opacity is one value of the config
  assert.deepEqual(e.badge, { size: 64, font: "", color: "", opacity: 1 });
  assert.deepEqual(entryFromNet({ ...NET, iface: "utun4" }).match, { vpn: "utun4" });
  assert.deepEqual(entryFromNet(null).match, { subnet: "" });
});

test("validateEntry", () => {
  const others = [HOME];
  const ok = { ...HOME, name: "OFFICE" };
  assert.equal(validateEntry(ok, others), null);
  assert.equal(validateEntry(HOME, others.filter((e) => e !== HOME)), null);
  assert.equal(validateEntry({ ...ok, name: "" }, others), "Type a badge text.");
  assert.equal(validateEntry({ ...ok, name: "A".repeat(25) }, others), "Use 24 characters or fewer.");
  assert.equal(validateEntry({ ...ok, name: "home" }, others), "A network with this name exists.");
  assert.equal(validateEntry({ ...ok, match: {} }, others), "Give a local network or a VPN interface.");
  assert.equal(validateEntry({ ...ok, match: { subnet: "" } }, others), "Give a local network or a VPN interface.");
  assert.equal(validateEntry({ ...ok, match: { gateway: "192.168.0.1" } }, others), "Give a local network or a VPN interface.");
  assert.equal(validateEntry({ ...ok, match: { subnet: "10.0.0.0/33" } }, others), "Type an IP address, for example 192.168.0.12.");
  assert.equal(validateEntry({ ...ok, match: { subnet: "192.168.0.12" } }, others), null);
  assert.equal(validateEntry({ ...ok, match: { subnet: "192.168.0" } }, others), "Type an IP address, for example 192.168.0.12.");
  assert.equal(validateEntry({ ...ok, match: { vpn: "en0" } }, others), "Write the VPN interface as utunN or utun*.");
  assert.equal(validateEntry({ ...ok, match: { vpn: "utun*" } }, others), null);
  assert.equal(validateEntry({ ...ok, background: "red" }, others), "Use #rrggbb for the background color.");
  assert.equal(validateEntry({ ...ok, background: "#102030" }, others), null); // the old color form
  assert.equal(validateEntry({ ...ok, background: 5 }, others), "The background is a color, an image, or both.");
  assert.equal(validateEntry({ ...ok, background: { image: "/tmp/x.png", fit: "cover" } }, others), "The image must be in mods/net-badge/backgrounds/.");
  assert.equal(validateEntry({ ...ok, background: { image: "mods/net-badge/backgrounds/../x.png", fit: "cover" } }, others), "The image must be in mods/net-badge/backgrounds/.");
  assert.equal(validateEntry({ ...ok, background: { image: IMG, fit: "fill" } }, others), "Fit must be cover or contain.");
  assert.equal(validateEntry({ ...ok, background: { image: IMG, fit: "contain" } }, others), null);
  // A color AND an image.
  assert.equal(validateEntry({ ...ok, background: { color: "#102030", image: IMG, fit: "cover", image_opacity: 0.6 } }, others), null);
  assert.equal(validateEntry({ ...ok, background: { ...BACKGROUND, image_opacity: 2 } }, others), "Image opacity must be from 0 to 1.");
  assert.equal(validateEntry({ ...ok, badge: { ...BADGE, color: "red" } }, others), "Use #rrggbb for the badge color, or leave it empty.");
  assert.equal(validateEntry({ ...ok, badge: { ...BADGE, color: "#ff0000", opacity: 0.4 } }, others), null);
  assert.equal(validateEntry({ ...ok, badge: { ...BADGE, opacity: -1 } }, others), "Badge opacity must be from 0 to 1.");
  assert.equal(validateEntry({ ...ok, opacity: 1.5 }, others), null); // the opacity of an old profile is not a profile field now
  assert.equal(validateEntry({ ...ok, badge: { size: 4, font: "" } }, others), "Text size must be from 8 to 200 px.");
  assert.equal(validateEntry({ ...ok, badge: { size: 14, font: 5 } }, others), "The font must be a name.");
});

test("parseConfig and serialize", () => {
  assert.deepEqual(parseConfig(null), emptyConfig());
  assert.equal(parseConfig("{"), null);
  assert.equal(parseConfig("[]"), null);
  assert.equal(parseConfig(JSON.stringify({ networks: {} })), null);
  assert.equal(parseConfig(JSON.stringify({ terminal_opacity: 3, networks: [HOME] })), null);
  assert.equal(parseConfig(JSON.stringify({ networks: [HOME, HOME] })), null); // duplicate names
  const cfg = { version: 1, terminal_opacity: 0.6, networks: [HOME, VPN] };
  assert.deepEqual(parseConfig(serialize(cfg)), cfg);
  // Missing optional fields get their defaults.
  const bare = parseConfig(JSON.stringify({ networks: [{ name: "X", match: { vpn: "utun3" } }] }));
  assert.deepEqual(bare.networks[0], { name: "X", match: { vpn: "utun3" }, background: BACKGROUND, badge: BADGE });
  // An old file: a color string and an image object become the new background.
  const old = parseConfig(JSON.stringify({ networks: [{ name: "A", match: { subnet: "10.0.0.1" }, background: "#102030" }, { name: "B", match: { subnet: "10.0.0.2" }, background: { image: IMG, fit: "cover" } }] }));
  assert.deepEqual(old.networks.map((e) => e.background), [{ ...BACKGROUND, color: "#102030" }, { ...BACKGROUND, image: IMG }]);
  assert.ok(serialize(cfg).endsWith("\n"));
});

test("describeMatch", () => {
  assert.equal(describeMatch(HOME.match), "network 192.168.0.0/24");
  assert.equal(describeMatch({ gateway: "192.168.0.12", subnet: "192.168.0.12/24" }), "network 192.168.0.0/24");
  assert.equal(describeMatch({ subnet: "10.0.0.0/8" }), "network 10.0.0.0/8");
  assert.equal(describeMatch({ subnet: "192.168.0.12" }), "machine 192.168.0.12");
  assert.equal(describeMatch({ vpn: "utun*" }), "VPN utun*");
});

// A root with a tab block: the look goes on its pane frame, terminal_opacity on the root.
const framed = (bg) => ({ id: "root", type: "row", background: "canvas", children: [{ id: "main", type: "block", content: { tab: "active", pane: { background: bg, radius: 10 } } }] });
const paneBg = (root) => tabPane(root).background;

test("look: record, apply, restore", () => {
  const root = framed("background");
  const saved = pickLook(root);
  assert.deepEqual(saved, { background: "background" }); // terminal_opacity was not set
  // Each pane draws its own background now: the pane frame keeps its paint.
  const home = lookFor(HOME, saved, false, 0.9);
  assert.deepEqual(home, { background: "background", terminal_opacity: 0.9 });
  const applied = applyLook(framed("#102030"), home);
  assert.equal(paneBg(applied), "background"); // an old paint from the mod goes back to the default
  assert.equal(applied.background, "canvas"); // the root paint is not touched
  assert.equal(applied.terminal_opacity, 0.9);
  assert.equal(tabPane(applied).radius, 10);
  assert.equal(paneBg(root), "background"); // no mutation
  // An entry without a background or opacity keeps the recorded default for that field.
  assert.deepEqual(lookFor(VPN, saved), { background: "background" });
  // No entry: back to the recorded default; a field the layout did not have goes away.
  const back = applyLook(applied, lookFor(null, saved));
  assert.deepEqual(back, root);
  assert.equal("terminal_opacity" in back, false);
  assert.equal(sameLook(root, saved), true);
  assert.equal(sameLook(applied, saved), false);
  assert.equal(sameLook(applied, home), true);
  // A background (color or image) without an opacity gets IMAGE_OPACITY, else the terminal covers it.
  const img = { ...HOME, background: { ...BACKGROUND, image: IMG, fit: "contain" } };
  assert.deepEqual(lookFor(img, saved), { background: "background", terminal_opacity: IMAGE_OPACITY });
  // The terminal opacity of the config applies to every pane: with any profile, and with none.
  assert.deepEqual(lookFor(img, saved, false, 0.4), { background: "background", terminal_opacity: 0.4 });
  assert.deepEqual(lookFor(null, saved, false, 0.4), { background: "background", terminal_opacity: 0.4 });
  assert.deepEqual(lookFor(VPN, saved, true, 1), { background: "background", terminal_opacity: 1 });
  // Herdr stores opacity as a 32-bit float: 0.95 comes back as 0.949999988079071.
  assert.equal(sameLook({ ...applied, terminal_opacity: 0.949999988079071 }, { background: "background", terminal_opacity: 0.95 }), true);
  assert.equal(sameLook({ ...applied, terminal_opacity: 0.94 }, { background: "background", terminal_opacity: 0.95 }), false);
  assert.equal(sameLook({ ...applied, terminal_opacity: 0.899999976158142 }, home), true);
});

const TREE = {
  id: "root", type: "row", background: "canvas",
  children: [
    { id: "sidebar", type: "column", size: { px: 268 }, children: [{ id: "spaces-stack", type: "stack", active: "spaces", children: [] }] },
    { id: "main", type: "block", floating: [{ id: "net-badge", content: { mod: "net-badge" }, edge: "top", align: "end" }], content: { tab: "active" } },
    { id: "theme-panel", type: "column", hidden: true, children: [] },
  ],
};

test("foldClicks puts the clicks of layouts/.state into the tree", () => {
  const state = {
    nodes: { sidebar: { size: { px: 402.0 } }, "theme-panel": { hidden: false }, "spaces-stack": { active: "tree" }, gone: { size: { px: 9 } } },
    theme: { light: "rose-pine-dawn", dark: "rose-pine-moon" },
    file: { id: "root" },
  };
  const { tree, skipped } = foldClicks(TREE, state);
  assert.deepEqual(skipped, []);
  assert.deepEqual(tree.theme, { light: "rose-pine-dawn", dark: "rose-pine-moon" });
  assert.deepEqual(tree.children[0].size, { px: 402 });
  assert.equal(tree.children[0].children[0].active, "tree");
  assert.equal(tree.children[2].hidden, false);
  assert.equal("file" in tree, false);
  assert.deepEqual(tree.children[1], TREE.children[1]);
  assert.deepEqual(TREE.children[0].size, { px: 268 }); // no mutation
  assert.equal(TREE.theme, undefined);
});

test("foldClicks: no state, and clicks it cannot fold", () => {
  assert.deepEqual(foldClicks(TREE, null), { tree: TREE, skipped: [] });
  const { skipped } = foldClicks(TREE, { nodes: { main: { pane: { header_height: 15 } }, root: { font_size: 16 } }, spots: {} });
  assert.deepEqual(skipped, ["main.pane", "spots"]);
  assert.equal(foldClicks(TREE, { nodes: { root: { font_size: 16 } } }).tree.font_size, 16);
});

test("plan: switch only when the target look changes", () => {
  const root = framed("background");
  // First poll on a matching network: record the default, apply the entry.
  let p = plan(root, HOME, null, null, false, 0.9);
  assert.equal(p.call, true);
  assert.deepEqual(p.look, { background: "background", terminal_opacity: 0.9 });
  assert.deepEqual(p.saved, { background: "background" });
  // Next poll, same network: no call, even though the default is kept.
  const after = applyLook(root, p.look);
  const q = plan(after, HOME, p.saved, p.key, false, 0.9);
  assert.equal(q.call, false);
  assert.deepEqual(q.saved, { background: "background" });
  // Network gone: restore the recorded default, then forget it.
  const r = plan(after, null, q.saved, q.key);
  assert.equal(r.call, true);
  assert.deepEqual(r.look, { background: "background" });
  assert.equal(r.saved, null);
  // Nothing matched and nothing recorded: never a call.
  const s = plan(root, null, null, r.key);
  assert.equal(s.call, false);
  assert.equal(plan(root, null, null, null).call, false);
  // A match whose look is already on the layout (after a restart): no call.
  assert.equal(plan(after, HOME, { background: "background" }, null, false, 0.9).call, false);
  // An entry without a background or opacity keeps the default look.
  const v = plan(after, VPN, { background: "background" }, p.key);
  assert.equal(v.call, true);
  assert.deepEqual(v.look, { background: "background" });
});

test("plan: a changed terminal opacity applies again", () => {
  const root = framed("background");
  const p = plan(root, HOME, null, null, false, 0.9);
  const q = plan(applyLook(root, p.look), HOME, p.saved, p.key, false, 0.5);
  assert.equal(q.call, true);
  assert.equal(q.look.terminal_opacity, 0.5);
});

test("plan: the terminal opacity of the config applies when no profile matches this Mac", () => {
  const root = framed("background");
  const a = plan(root, null, null, null, false, 0.6);
  assert.equal(a.call, true);
  assert.equal(a.look.terminal_opacity, 0.6);
  assert.deepEqual(a.saved, { background: "background" }); // the look before the mod changed it
  // The field is emptied: back to the saved look, and the record is dropped.
  const b = plan(applyLook(root, a.look), null, a.saved, a.key, false, null);
  assert.equal(b.call, true);
  assert.equal("terminal_opacity" in b.look, false);
  assert.equal(b.saved, null);
});

test("opacityFrom: the text of the terminal opacity field", () => {
  assert.equal(opacityFrom(""), null);      // empty: the default
  assert.equal(opacityFrom("  "), null);
  assert.equal(opacityFrom("0.6"), 0.6);
  assert.equal(opacityFrom(" 1 "), 1);
  assert.equal(opacityFrom("0"), 0);
  assert.equal(opacityFrom("1.5"), undefined); // not valid
  assert.equal(opacityFrom("-0.1"), undefined);
  assert.equal(opacityFrom("abc"), undefined);
});

test("parseConfig: one terminal opacity for all panes", () => {
  const net = (name, ip, more = {}) => ({ name, match: { subnet: ip }, ...more });
  assert.equal(parseConfig(JSON.stringify({ networks: [net("A", "10.0.0.1")] })).terminal_opacity, null);
  assert.equal(emptyConfig().terminal_opacity, null);
  // An old file: the first valid opacity of a profile becomes the value of the config, and the profiles lose the field.
  const old = parseConfig(JSON.stringify({ networks: [net("A", "10.0.0.1"), net("B", "10.0.0.2", { opacity: 7 }), net("C", "10.0.0.3", { opacity: 0.6 }), net("D", "10.0.0.4", { opacity: 0.3 })] }));
  assert.equal(old.terminal_opacity, 0.6);
  assert.equal(old.networks.some((e) => "opacity" in e), false);
  // A file that has the key keeps its value, also null.
  assert.equal(parseConfig(JSON.stringify({ terminal_opacity: null, networks: [net("C", "10.0.0.3", { opacity: 0.6 })] })).terminal_opacity, null);
  assert.equal(parseConfig(JSON.stringify({ terminal_opacity: 0.25, networks: [net("C", "10.0.0.3", { opacity: 0.6 })] })).terminal_opacity, 0.25);
  assert.equal(parseConfig(JSON.stringify({ terminal_opacity: "0.5", networks: [] })), null);
});

test("withPreview: the draft of the editor replaces the saved profile while it is fresh", () => {
  const a = { name: "A", match: { subnet: "10.0.0.1" }, background: { ...BACKGROUND }, badge: { ...BADGE } };
  const b = { name: "B", match: { repo: "tools" }, background: { ...BACKGROUND }, badge: { ...BADGE } };
  const list = [a, b], now = 1000000;
  const draft = { ...a, background: { ...BACKGROUND, color: "#ff0000" } };
  assert.equal(withPreview(list, null, now), list);
  assert.equal(withPreview(list, "x", now), list);
  // An edit of profile 0.
  assert.deepEqual(withPreview(list, { index: 0, entry: draft, at: now - 10 }, now), [draft, b]);
  assert.equal(list[0], a); // no mutation
  // A new profile (index -1) goes to the end.
  const c = { ...a, name: "C", match: { subnet: "10.0.0.3" } };
  assert.deepEqual(withPreview(list, { index: -1, entry: c, at: now }, now), [a, b, c]);
  // A preview that the editor no longer renews (the editor closed) does not count.
  assert.equal(withPreview(list, { index: 0, entry: draft, at: now - PREVIEW_TTL_MS }, now), list);
  assert.equal(withPreview(list, { index: 0, entry: draft }, now), list);
  // A draft that is not valid, or an index outside the list, does not count.
  assert.equal(withPreview(list, { index: 0, entry: { ...draft, name: "B" }, at: now }, now), list);
  assert.equal(withPreview(list, { index: 0, entry: { ...draft, background: { ...BACKGROUND, color: "#ff" } }, at: now }, now), list);
  assert.equal(withPreview(list, { index: 5, entry: draft, at: now }, now), list);
});

test("fontOptions: default row, used fonts, then all by name", () => {
  const all = ["Menlo", "geist", "Arial", "Zapfino"];
  assert.deepEqual(fontOptions(all, ["Zapfino", "", "zapfino", "Ghost Font"], null).map((o) => o.value),
    ["", "Ghost Font", "Zapfino", "Arial", "geist", "Menlo"]);
  assert.equal(fontOptions(all, [], null)[0].label, FONT_DEFAULT);
  assert.deepEqual(fontOptions(all, [], ""), fontOptions(all, [], null));
});

test("fontOptions: the filter ignores case and drops the default row", () => {
  const all = ["Menlo", "Geist", "Geist Mono", "Arial"];
  assert.deepEqual(fontOptions(all, ["Arial"], "GEI").map((o) => o.value), ["Geist", "Geist Mono"]);
  assert.deepEqual(fontOptions(all, ["Arial"], " ar ").map((o) => o.value), ["Arial"]);
  assert.deepEqual(fontOptions(all, [], "no such font"), []);
});

test("stepIndex stays inside the list", () => {
  assert.equal(stepIndex(-1, 1, 3), 0);
  assert.equal(stepIndex(2, 1, 3), 2);
  assert.equal(stepIndex(0, -1, 3), 0);
  assert.equal(stepIndex(5, 0, 3), 2);
  assert.equal(stepIndex(0, 1, 0), -1);
});

const repoEntry = (name, repo) => ({ name, match: { repo }, background: { ...BACKGROUND }, badge: { ...BADGE } });
const ipEntry = (name, subnet) => ({ name, match: { subnet }, background: { ...BACKGROUND }, badge: { ...BADGE } });

test("repoNameOf: the folder that holds the common .git folder", () => {
  assert.equal(repoNameOf("/Users/x/dev/exampleapp/.git\n"), "exampleapp");
  assert.equal(repoNameOf("/Users/x/dev/exampleapp/.git/"), "exampleapp");
  assert.equal(repoNameOf("/srv/git/tools.git\n"), "tools");                  // bare repo
  assert.equal(repoNameOf("/Users/x/super/.git/modules/lib\n"), "lib");       // submodule
  assert.equal(repoNameOf("--path-format=absolute\n.git\n"), null);           // an old git echoes the flag
  assert.equal(repoNameOf(".git\n"), null);
  assert.equal(repoNameOf("/.git\n"), null);
  assert.equal(repoNameOf(""), null);
});

test("repo profiles: kind, lookup, never a machine", () => {
  const list = [ipEntry("MYMAC", "192.168.0.12"), repoEntry("SHIFT", "ExampleApp")];
  assert.equal(matchKind(list[1]), "repo");
  assert.equal(matchKind(list[0]), "ip");
  assert.equal(matchKind({ match: { vpn: "utun*" } }), "vpn");
  assert.equal(entryForRepo(list, "exampleapp"), list[1]);                    // case ignored
  assert.equal(entryForRepo(list, "other"), null);
  assert.equal(entryForRepo(list, null), null);
  assert.equal(matchesIp(list[1], "192.168.0.12"), false);
  assert.equal(entryFor([list[1]], { ip: "192.168.0.12", iface: "en9", ifaces: ["en9"] }), null);
  assert.equal(hasRepoProfile(list), true);
  assert.equal(hasRepoProfile([list[0]]), false);
  assert.equal(describeMatch({ repo: "exampleapp" }), "repo exampleapp");
});

test("entryForPane: the repo profile first, then the machine", () => {
  const mymac = ipEntry("MYMAC", "192.168.0.12"), vps = ipEntry("VPS", "192.168.0.19"), shift = repoEntry("SHIFT", "exampleapp");
  const list = [mymac, vps, shift], net = { ip: "192.168.0.12", iface: "en9", ifaces: ["en9"] };
  assert.equal(entryForPane(list, { repo: "exampleapp", target: null, net }), shift);
  assert.equal(entryForPane(list, { repo: "exampleapp", target: { ip: "192.168.0.19" }, net }), shift);
  assert.equal(entryForPane(list, { repo: "dotfiles", target: null, net }), mymac);
  assert.equal(entryForPane(list, { repo: null, target: { ip: "192.168.0.19" }, net }), vps);
  assert.equal(entryForPane(list, { repo: null, target: { ip: null }, net }), null);   // a target that did not resolve
  assert.equal(entryForPane([shift], { repo: null, target: null, net }), null);
});

test("validateEntry and parseConfig: repo profiles", () => {
  assert.equal(validateEntry(repoEntry("SHIFT", "exampleapp"), []), null);
  assert.equal(validateEntry(repoEntry("SHIFT", "  "), []), "Type a repo name.");
  assert.equal(validateEntry(repoEntry("SHIFT", "dev/exampleapp"), []), "A repo name has no /.");
  assert.equal(validateEntry(repoEntry("TWO", "ExampleApp"), [repoEntry("SHIFT", "exampleapp")]), "A profile for this repo exists.");
  assert.equal(validateEntry(repoEntry("vps", "vps"), [ipEntry("VPS", "192.168.0.19")]), "A network with this name exists.");
  const cfg = parseConfig(JSON.stringify({ version: 1, networks: [{ ...repoEntry("SHIFT", " exampleapp "), opacity: 0.5 }] }));
  assert.equal("opacity" in cfg.networks[0], false);                          // a profile has no terminal opacity
  assert.deepEqual(cfg.networks[0].match, { repo: "exampleapp" });
  assert.equal(entryFromRepo("a-very-long-repository-name-here").name.length, 24);
  assert.equal(matchKind(entryFromRepo("")), "repo");                         // an empty repo field is still the repo kind
  assert.equal(isRepo(entryFromRepo("")), false);
  assert.deepEqual(entryFromRepo("exampleapp").match, { repo: "exampleapp" });
});

test("plan: a repo profile in the config makes the terminal translucent", () => {
  const root = { terminal_opacity: 1, children: [{ content: { tab: "active", pane: { background: "background" } } }] };
  const base = pickLook(root);
  // No network profile here, one repo profile in the config.
  const a = plan(root, null, null, null, true);
  assert.equal(a.call, true);
  assert.equal(a.look.terminal_opacity, IMAGE_OPACITY);
  assert.deepEqual(a.saved, base);
  // The terminal opacity of the config wins, also 1.
  const plainEntry = { name: "SOLID", match: { subnet: "10.0.0.1" }, background: { ...BACKGROUND }, badge: { ...BADGE } };
  assert.equal(plan(root, plainEntry, null, null, true, 1).look.terminal_opacity, 1);
  // A network profile with a badge only: 0.8 because of the repo profile.
  assert.equal(plan(root, plainEntry, null, null, true).look.terminal_opacity, IMAGE_OPACITY);
  assert.deepEqual(plan(root, plainEntry, null, null, true).saved, base);
  // The last repo profile is deleted: back to the saved look, and the record is dropped.
  const now = applyLook(root, a.look);
  const b = plan(now, null, a.saved, a.key, false);
  assert.equal(b.call, true);
  assert.equal(b.look.terminal_opacity, 1);
  assert.equal(b.saved, null);
});

test("repoFromGit: a name, not a repo, or no answer", () => {
  assert.deepEqual(repoFromGit({ code: 0, stdout: "/Users/x/dev/exampleapp/.git\n" }), { known: true, name: "exampleapp" });
  assert.deepEqual(repoFromGit({ code: 128, stdout: "" }), { known: true, name: null });      // not a repo, or no such folder
  assert.deepEqual(repoFromGit({ code: 0, stdout: ".git\n" }), { known: true, name: null });  // an old git
  assert.deepEqual(repoFromGit(null), { known: false, name: null });                           // git could not start
});

test("repoFresh: a record younger than the TTL needs no git call", () => {
  assert.deepEqual(repoFresh({ name: "a", at: 1000 }, 1500, 600), { fresh: true, name: "a" });
  assert.deepEqual(repoFresh({ name: null, at: 1000 }, 1500, 600), { fresh: true, name: null });
});

test("repoFresh: an old record or no record needs a git call", () => {
  assert.deepEqual(repoFresh({ name: "a", at: 1000 }, 1600, 600), { fresh: false });
  assert.deepEqual(repoFresh(undefined, 1600, 600), { fresh: false });
});

test("repoRecord: a known answer stores the new name", () => {
  assert.deepEqual(repoRecord({ name: "a", at: 1 }, { known: true, name: "b" }, 9), { name: "b", at: 9 });
  assert.deepEqual(repoRecord({ name: "a", at: 1 }, { known: true, name: null }, 9), { name: null, at: 9 });
});

test("repoRecord: a failed call keeps the old name of the key and sets the time", () => {
  assert.deepEqual(repoRecord({ name: "a", at: 1 }, { known: false, name: null }, 9), { name: "a", at: 9 });
});

test("repoRecord: a failed call on a new key gives name null and sets the time", () => {
  assert.deepEqual(repoRecord(undefined, { known: false, name: null }, 9), { name: null, at: 9 });
});

test("fontOptions: exact duplicate names give one row", () => {
  assert.deepEqual(fontOptions(["Arial", "Arial", "Menlo"], ["Menlo"], null).map((o) => o.value), ["", "Menlo", "Arial"]);
});

test("hsvToHex: primaries, black, white, gray, lowercase", () => {
  assert.equal(hsvToHex(0, 1, 1), "#ff0000");
  assert.equal(hsvToHex(120, 1, 1), "#00ff00");
  assert.equal(hsvToHex(240, 1, 1), "#0000ff");
  assert.equal(hsvToHex(60, 1, 1), "#ffff00");
  assert.equal(hsvToHex(300, 1, 1), "#ff00ff");
  assert.equal(hsvToHex(200, 0.5, 0), "#000000");
  assert.equal(hsvToHex(200, 0, 1), "#ffffff");
  assert.equal(hsvToHex(200, 0, 0.5), "#808080");
});

test("hsvToHex: clamps out-of-range values and wraps the hue", () => {
  assert.equal(hsvToHex(360, 1, 1), "#ff0000");
  assert.equal(hsvToHex(-120, 1, 1), "#0000ff");
  assert.equal(hsvToHex(0, 5, 5), "#ff0000");
  assert.equal(hsvToHex(0, -1, -1), "#000000");
});

test("hexToHsv: primaries, black, white, gray", () => {
  assert.deepEqual(hexToHsv("#ff0000"), { h: 0, s: 1, v: 1 });
  assert.deepEqual(hexToHsv("#00ff00"), { h: 120, s: 1, v: 1 });
  assert.deepEqual(hexToHsv("#0000FF"), { h: 240, s: 1, v: 1 });
  assert.deepEqual(hexToHsv("#000000"), { h: 0, s: 0, v: 0 });
  assert.deepEqual(hexToHsv("#ffffff"), { h: 0, s: 0, v: 1 });
  const g = hexToHsv("#808080");
  assert.equal(g.s, 0);
  assert.ok(Math.abs(g.v - 128 / 255) < 1e-9);
});

test("hexToHsv: invalid input gives null", () => {
  for (const bad of ["", "#fff", "ff0000", "#gg0000", "#ff00000", null, undefined, 5]) assert.equal(hexToHsv(bad), null);
});

test("hsvToHex and hexToHsv: round trip over a color grid", () => {
  for (let r = 0; r < 256; r += 17) for (let g = 0; g < 256; g += 17) for (let b = 0; b < 256; b += 17) {
    const hex = "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
    const c = hexToHsv(hex);
    assert.equal(hsvToHex(c.h, c.s, c.v), hex);
  }
});

test("swatchColors: colors of other profiles first, then the fixed set, no duplicates", () => {
  const entries = [
    { background: { color: "#112233" }, badge: { color: "#AABBCC" } },
    { background: { color: null }, badge: { color: "" } },
    { background: { color: "#aabbcc" }, badge: { color: "nope" } },
    { background: { color: "#FF0000" }, badge: {} },
  ];
  assert.deepEqual(swatchColors(entries, ["#ff0000", "#00FF00", "#00ff00"]), ["#112233", "#aabbcc", "#ff0000", "#00ff00"]);
});

test("swatchColors: the fixed set shows in full, the other profiles are cut to fit max", () => {
  const fixed = ["#ff0000", "#00ff00", "#0000ff"];
  const many = Array.from({ length: 12 }, (_, i) => ({ background: { color: `#1000${String(i).padStart(2, "0")}` }, badge: {} }));
  const out = swatchColors(many, fixed, 8);
  assert.equal(out.length, 8);
  assert.deepEqual(out.slice(5), fixed);
  assert.deepEqual(out.slice(0, 5), many.slice(0, 5).map((e) => e.background.color));
  assert.deepEqual(swatchColors(many, fixed, 2), fixed);
  assert.equal(swatchColors(many, fixed).length, 15);
});

test("swatchColors: tolerates odd entries and an empty list", () => {
  assert.deepEqual(swatchColors([null, {}, { background: "#123456", badge: null }], ["#010203"]), ["#010203"]);
  assert.deepEqual(swatchColors([], []), []);
});
