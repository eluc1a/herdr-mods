import test from "node:test";
import assert from "node:assert/strict";
import { isCustom, copyName, nameError } from "./names.js";

test("isCustom", () => {
  const files = ["atom-one-dark", "win98", "my-ink"], layouts = ["main", "main-tree", "terminals", "win98"];
  assert.equal(isCustom("my-ink", files, layouts), true);
  assert.equal(isCustom("atom-one-dark", files, layouts), false);
  assert.equal(isCustom("win98", files, layouts), false);
  assert.equal(isCustom("graphite", files, layouts), false);
});
test("copyName", () => {
  assert.equal(copyName("ink", []), "my-ink");
  assert.equal(copyName("ink", ["my-ink", "my-ink-2"]), "my-ink-3");
  assert.equal(copyName("my-ink", ["my-ink"]), "my-ink-2");
});
test("nameError", () => {
  const taken = ["graphite", "my-ink"], layouts = ["main-tree"];
  assert.equal(nameError("", taken, layouts), "Type a name.");
  assert.equal(nameError("My Theme", taken, layouts), "Use lowercase letters, digits and hyphens.");
  assert.equal(nameError("my theme", taken, layouts), "Use lowercase letters, digits and hyphens.");
  assert.equal(nameError("ink", taken, layouts), "This is the name of a built-in theme.");
  assert.equal(nameError("main-tree", taken, layouts), "A layout has this name.");
  assert.equal(nameError("my-ink", taken, layouts), "A theme with this name exists.");
  assert.equal(nameError("ocean-2", taken, layouts), null);
});
