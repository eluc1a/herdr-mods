import { appHome, exec, hc, readTextFile, writeTextFile } from "herdr";
import { readNet } from "./model.js";

// The mod folder is a link into this repo (net-badge), so the config and the
// copied images live in the repo. A hidden file does not hot-reload the mod when it is saved.
export const modDir = () => appHome() + "/mods/net-badge";
export const configPath = () => modDir() + "/.networks.json";
export const backgroundsDir = () => modDir() + "/backgrounds";

export const readConfig = () => readTextFile(configPath());
// expected: the text last read (null for a new file); a stale snapshot rejects.
export const writeConfig = async (text, expected) => { await writeTextFile(configPath(), text, expected); };

const out = async (cmd, args) => {
  try { const r = await exec(cmd, args); return r.code === 0 ? r.stdout : ""; } catch { return ""; }
};

// The current network. Each command returns at once (no `route monitor`): exec buffers stdout.
export async function detect() {
  const route = await out("/sbin/route", ["-n", "get", "default"]);
  const iface = /^\s*interface:\s*(\S+)/m.exec(route)?.[1];
  const [ifconfig, nwi] = await Promise.all([iface ? out("/sbin/ifconfig", [iface]) : "", out("/usr/sbin/scutil", ["--nwi"])]);
  return readNet(route, ifconfig, nwi);
}

// POSIX path of the picked image, or null on Cancel (osascript exits non-zero, error -128).
export async function chooseImage() {
  try {
    const r = await exec("osascript", ["-e", "activate", "-e", 'POSIX path of (choose file of type {"public.image"} with prompt "Background image")']);
    return r.code === 0 ? r.stdout.trim() || null : null;
  } catch { return null; }
}

export async function listBackgrounds() {
  return (await out("ls", [backgroundsDir()])).split("\n").filter(Boolean);
}

// null on success, else the error text.
export async function copyImage(src, name) {
  try {
    await exec("mkdir", ["-p", backgroundsDir()]);
    const r = await exec("cp", [src, `${backgroundsDir()}/${name}`]);
    return r.code === 0 ? null : (r.stderr || `cp exited ${r.code}`).trim();
  } catch (e) { return String(e?.message || e); }
}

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

// `hc get <terminal> --json`: { foreground: { argv }, rows, cols, ... }, or null.
export async function terminalInfo(address) {
  try { const r = await hc(["get", address, "--json"]); return r.code === 0 ? JSON.parse(r.stdout) : null; } catch { return null; }
}

// The ssh host a herdr-core machine connects to (`hc machine ls`), or null.
export async function machineHost(name) {
  try {
    const r = await hc(["machine", "ls", "--json"]);
    const m = r.code === 0 ? JSON.parse(r.stdout).machines?.find((x) => x.name === name) : null;
    return m?.host ?? null;
  } catch { return null; }
}

// The IPv4 address of an ssh host: ssh's own config first (`ssh -G` resolves Host aliases),
// then the system resolver. null when it does not resolve.
export async function hostIp(host) {
  const name = /^hostname (\S+)$/m.exec(await out("/usr/bin/ssh", ["-G", host]))?.[1] ?? host;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) return name;
  const r = await out("/usr/bin/dscacheutil", ["-q", "host", "-a", "name", name]);
  return /^ip_address: (\d+\.\d+\.\d+\.\d+)$/m.exec(r)?.[1] ?? null;
}

// Herdr's image() draws nothing for a file reached through the mods/net-badge link, so the
// headers draw a copy in data/net-badge (a real folder). The config keeps the repo path.
export const drawPath = (path) => `data/net-badge/backgrounds/${path.split("/").pop()}`;

// True when the draw copy of the image equals the image (copied now when missing or different).
export const syncImage = (path) => drawCopy(`${appHome()}/${path}`, path);

// The draw copy of the image at path, made from the file src. The editor's preview uses it for a
// picked image that is not saved yet (src is the picked file). True when the copy equals src.
export async function drawCopy(src, path) {
  const dst = `${appHome()}/${drawPath(path)}`;
  try {
    if ((await exec("/usr/bin/cmp", ["-s", src, dst])).code === 0) return true;
    const tmp = `${dst}.${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await exec("mkdir", ["-p", dst.slice(0, dst.lastIndexOf("/"))]);
    if ((await exec("cp", [src, tmp])).code !== 0) return false;
    return (await exec("mv", ["-f", tmp, dst])).code === 0; // a rename: other panes never read half a file
  } catch { return false; }
}

// [width, height] in px of an image under the app folder (a path like mods/net-badge/backgrounds/x.png), or null.
export const imageSize = (path) => fileSize(`${appHome()}/${path}`);

// [width, height] in px of an image file (a full path), or null.
export async function fileSize(file) {
  const r = await out("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", file]);
  const w = /pixelWidth: (\d+)/.exec(r)?.[1], h = /pixelHeight: (\d+)/.exec(r)?.[1];
  return w && h ? [+w, +h] : null;
}

// `git rev-parse --git-common-dir` for a folder, as { code, stdout }; null when exec rejects
// (git or the folder is missing, or the machine is unreachable). A non-zero exit resolves, not rejects.
// `on` stays out for this Mac (machine is null).
export async function gitCommonDir(cwd, machine) {
  const opts = { timeout: 3000 };
  if (machine) opts.on = machine;
  try {
    const r = await exec("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], opts);
    return { code: r.code, stdout: r.stdout };
  } catch { return null; }
}
