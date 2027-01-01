// Shared helpers for the browser tests. They need Playwright and the Chromium
// that belongs to it; branded Chrome no longer loads extensions from the
// command line. Playwright may be installed anywhere: set PLAYWRIGHT_MODULE to
// its folder if Node does not find it by itself, and CHROMIUM_PATH to use another
// Chromium or "Chrome for Testing" than the one Playwright expects.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const EXTENSION_PARTS = ["manifest.json", "background.js", "content-scripts", "icons", "options", "shared"];

function loadPlaywright() {
  try {
    return require(process.env.PLAYWRIGHT_MODULE || "playwright");
  } catch (err) {
    throw new Error(`Playwright not found, see "Tests" in README.md (${err.message.split("\n")[0]})`);
  }
}

// Starts a browser with a fresh profile and a copy of the extension, so that
// neither the user's own Chrome nor this folder is touched.
async function startBrowser() {
  const {chromium} = loadPlaywright();
  const executablePath = process.env.CHROMIUM_PATH || chromium.executablePath();
  // checked here, because Playwright leaves a temporary folder behind otherwise
  if (!fs.existsSync(executablePath)) {
    throw new Error(`Chromium not found, see "Tests" in README.md: ${executablePath}`);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turbo-geolinks-test-"));
  const extension = path.join(dir, "extension");
  for (const part of EXTENSION_PARTS) {
    fs.cpSync(path.join(root, part), path.join(extension, part), {recursive: true});
  }
  const removeDir = () => fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5});
  let context;
  try {
    context = await chromium.launchPersistentContext(path.join(dir, "profile"), {
      channel: "chromium", // the full browser; the headless shell has no extensions
      executablePath,
      viewport: {width: 1280, height: 650},
      // Playwright hides scrollbars by default, but their width matters here
      ignoreDefaultArgs: ["--hide-scrollbars"],
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
    });
    const worker = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker", {timeout: 15000}));
    return {
      context,
      worker,
      optionsUrl: `chrome-extension://${new URL(worker.url()).host}/options/options.html`,
      async close() {
        await context.close();
        removeDir();
      }
    };
  } catch (err) {
    await context?.close();
    removeDir();
    throw err;
  }
}

module.exports = {startBrowser};
