// Bundles the page into ./public with content-hashed names, so browsers can cache them forever.
import { build } from "esbuild";
import { copyFileSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { buildDawg } from "./dawg.mjs";

const out = new URL("../public/", import.meta.url);
for (const f of readdirSync(out)) if (/^(app|style)-.*\.(js|css)$/.test(f)) rmSync(new URL(f, out));

const result = await build({
  entryPoints: { app: "client/main.ts", style: "client/style.css" },
  bundle: true, minify: true, format: "esm", target: ["es2022", "safari16"],
  entryNames: "[name]-[hash]", outdir: "public", metafile: true, logLevel: "warning",
});
const names = Object.keys(result.metafile.outputs).map((p) => p.replace(/^public\//, "/"));
const page = readFileSync(new URL("../client/index.html", import.meta.url), "utf8")
  .replace("%APP%", names.find((n) => n.endsWith(".js")))
  .replace("%CSS%", names.find((n) => n.endsWith(".css")));
writeFileSync(new URL("index.html", out), page);
copyFileSync(new URL("../data/words.txt", import.meta.url), new URL("words.txt", out));
// The word lists, packed for the server and the computer player.
for (const name of ["words", "common"]) {
  const list = readFileSync(new URL(`../data/${name}.txt`, import.meta.url), "utf8").trim().split("\n");
  writeFileSync(new URL(`../data/${name}.bin`, import.meta.url), buildDawg(list));
}
console.log("built", names.join(" "));
