// Opens the built website in a real browser and plays the demo: carve, cheat three ways, put it back.
// Fails on any console error, failed request or wrong verdict. Run `npm run build` first.
import { chromium } from "playwright";
import { createRelay } from "../src/server.js";
import { Store } from "../src/store.js";

const server = createRelay({ store: new Store() });
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
const problems = [];
const check = (ok, what) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) problems.push(what);
};

try {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const page = await browser.newPage({ viewport });
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("requestfailed", (r) => errors.push(`failed ${r.url()}`));
    page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
    const size = `${viewport.width}px`;

    await page.goto(url, { waitUntil: "load" });
    check((await page.title()) === "Obelisk", `${size}: title`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    check(!wide, `${size}: nothing wider than the screen`);

    const verdict = () => page.textContent("#verdict");
    const settle = (prefix) =>
      page.waitForFunction((p) => document.getElementById("verdict").textContent.startsWith(p), prefix, {
        timeout: 20_000,
      });

    await settle("Verified");
    const before = Number(await page.textContent("#count"));
    await page.fill("#memory", "Refunds above $500 need two signatures");
    await page.click("#carve");
    await page.waitForFunction((n) => Number(document.getElementById("count").textContent) === n, before + 1);
    check((await verdict()).startsWith("Verified"), `${size}: a new entry verifies`);

    for (const cheat of ["edit", "drop", "swap"]) {
      await page.click(`#${cheat}`);
      await settle("Caught");
      check(true, `${size}: ${cheat} is caught`);
      await page.click("#heal");
      await settle("Verified");
    }
    check(true, `${size}: putting it back verifies again`);

    for (let i = 0; i < 5; i++) {
      await page.click(`#t${i}`);
      check(((await page.textContent("#snip")) ?? "").trim().length > 0, `${size}: install tab ${i} has code`);
    }
    check(errors.length === 0, `${size}: no errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
    await page.close();
  }

  const page = await browser.newPage();
  await page.goto(url);
  const meta = (k) => page.getAttribute(`meta[property="${k}"], meta[name="${k}"]`, "content").catch(() => null);
  const image = await meta("og:image");
  check(Boolean(image), "share card declared");
  if (image && !/^https:\/\//.test(image)) console.log("warn og:image is relative: X will show the link without a picture");
} finally {
  await browser.close();
  server.close();
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s)`);
  process.exit(1);
}
console.log("\nsite ok");
