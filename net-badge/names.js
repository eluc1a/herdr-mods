// File names for background images copied into the mod folder.

export const BACKGROUNDS = "mods/net-badge/backgrounds";
const EXTS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff"];

// A safe, unused file name for the picked image; null when it is not an image Herdr draws.
export function imageName(srcPath, taken) {
  const file = String(srcPath).split("/").pop();
  const dot = file.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = file.slice(dot + 1).toLowerCase();
  if (!EXTS.includes(ext)) return null;
  const base = file.slice(0, dot).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "image";
  let name = `${base}.${ext}`, n = 2;
  while (taken.includes(name)) name = `${base}-${n++}.${ext}`;
  return name;
}

export const imagePath = (name) => `${BACKGROUNDS}/${name}`;
