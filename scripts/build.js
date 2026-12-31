// Builds the website into dist/: static files, plus the real protocol code bundled for the browser.
import { cp, rm } from "node:fs/promises";
import { build } from "esbuild";

const at = (p) => new URL(`../${p}`, import.meta.url).pathname;
await rm(at("dist"), { recursive: true, force: true });
await cp(at("web"), at("dist"), { recursive: true, filter: (f) => !f.endsWith("demo.js") });
await build({
  entryPoints: [at("web/demo.js")],
  outfile: at("dist/demo.js"),
  bundle: true,
  format: "esm",
  minify: true,
  target: "es2022",
  legalComments: "none",
});
console.log("dist/ built");
