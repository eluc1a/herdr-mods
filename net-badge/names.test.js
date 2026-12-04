import test from "node:test";
import assert from "node:assert/strict";
import { imageName, imagePath, BACKGROUNDS } from "./names.js";

test("imageName", () => {
  assert.equal(imageName("/Users/me/Pictures/Home Office.JPG", []), "home-office.jpg");
  assert.equal(imageName("/x/sky.png", ["sky.png"]), "sky-2.png");
  assert.equal(imageName("/x/sky.png", ["sky.png", "sky-2.png"]), "sky-3.png");
  assert.equal(imageName("/x/日本 ☕.webp", []), "image.webp");
  assert.equal(imageName("/x/Café Bleu.PNG", []), "cafe-bleu.png");
  assert.equal(imageName("/x/noext", []), null);
  assert.equal(imageName("/x/movie.mov", []), null);
  assert.equal(imageName("/x/a.svg", []), null);
});

test("imagePath", () => {
  assert.equal(BACKGROUNDS, "mods/net-badge/backgrounds");
  assert.equal(imagePath("sky.png"), "mods/net-badge/backgrounds/sky.png");
});
