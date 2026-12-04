export const BUILTINS = ["graphite", "ink", "moss", "paper"];

export const isCustom = (name, fileNames, layoutNames) =>
  fileNames.includes(name) && name !== "atom-one-dark" && !layoutNames.includes(name);

export function copyName(source, taken) {
  const base = source.startsWith("my-") ? source : `my-${source}`;
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function nameError(name, taken, layoutNames) {
  if (!name) return "Type a name.";
  if (!/^[a-z0-9-]+$/.test(name)) return "Use lowercase letters, digits and hyphens.";
  if (BUILTINS.includes(name)) return "This is the name of a built-in theme.";
  if (layoutNames.includes(name)) return "A layout has this name.";
  if (taken.includes(name)) return "A theme with this name exists.";
  return null;
}
