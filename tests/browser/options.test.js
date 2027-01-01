// Options page in a real browser. Needs no network. See "Tests" in README.md.
const test = require("node:test");
const assert = require("node:assert/strict");
const {startBrowser} = require("./helper.js");

let browser;
test.before(async () => {
  browser = await startBrowser();
});
test.after(() => browser?.close());
test.beforeEach(() => browser.worker.evaluate(() => chrome.storage.sync.clear()));
test.afterEach(async () => {
  for (const page of browser.context.pages()) {
    if (page.url().startsWith("chrome-extension:")) await page.close();
  }
});

async function openOptions(initScript) {
  const page = await browser.context.newPage();
  page.warnings = 0; // "leave page?" dialogs
  page.on("dialog", (dialog) => {
    page.warnings++;
    return dialog.accept();
  });
  if (initScript) await page.addInitScript(initScript);
  await page.goto(browser.optionsUrl);
  await page.locator(".link-row").first().waitFor();
  return page;
}

const box = (page, name) => page.getByLabel(name, {exact: true});
const clickName = (page, name) => page.getByText(name, {exact: true}).click();
const names = (page) => page.locator(".link-label").allInnerTexts();
const storedPrefs = () => browser.worker.evaluate(async () => (await chrome.storage.sync.get("linkPrefs")).linkPrefs);
const disabledIds = async () => (await storedPrefs()).filter((link) => !link.enabled).map((link) => link.id);

async function expectStatus(page, text) {
  await page.waitForFunction((wanted) => document.getElementById("status").textContent === wanted, text, {timeout: 3000})
    .catch(async () => assert.equal(await page.textContent("#status"), text));
}
async function save(page) {
  await page.click("#save-button");
  await expectStatus(page, "Gespeichert.");
}

test("shows all 15 links, and a click on a name switches it", async () => {
  const page = await openOptions();
  assert.equal(await page.locator(".link-row").count(), 15);
  const before = await box(page, "Bing Maps").isChecked();
  await clickName(page, "Bing Maps");
  assert.equal(await box(page, "Bing Maps").isChecked(), !before);
  await expectStatus(page, "Nicht gespeicherte Änderungen");
});

test("saved state and order survive a reload", async () => {
  const page = await openOptions();
  const [first, second, ...rest] = await names(page);
  await clickName(page, "Bing Maps");
  await page.getByLabel(`${first} nach unten verschieben`).click();
  await save(page);
  assert.deepEqual(await disabledIds(), ["bing_maps"]);

  await page.reload();
  await page.locator(".link-row").first().waitFor();
  assert.equal(page.warnings, 0);
  assert.deepEqual(await names(page), [second, first, ...rest]);
  assert.equal(await box(page, "Bing Maps").isChecked(), false);
});

test("warns before unsaved changes are lost", async () => {
  const page = await openOptions();
  await clickName(page, "Bing Maps");
  await page.reload();
  assert.equal(page.warnings, 1);
  assert.equal(await storedPrefs(), undefined);
});

test("moving by keyboard keeps the focus on the moved link", async () => {
  const page = await openOptions();
  const [first, second] = await names(page);
  const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label"));
  await page.getByLabel(`${second} nach oben verschieben`).focus();
  await page.keyboard.press("Enter");
  // now at the top, where "up" is disabled
  assert.equal(await focused(), `${second} nach unten verschieben`);
  assert.equal(await page.textContent("#move-status"), `${second}: Position 1 von 15`);
  await page.keyboard.press("Enter");
  assert.equal(await focused(), `${second} nach unten verschieben`);
  assert.deepEqual((await names(page)).slice(0, 2), [first, second]);
});

test("the save bar never hides the focused button", async () => {
  const page = await openOptions();
  await page.setViewportSize({width: 800, height: 450});
  const [first] = await names(page);
  await page.getByLabel(`${first} nach unten verschieben`).focus();
  for (let i = 1; i < 15; i++) {
    await page.keyboard.press("Enter");
    const visible = await page.evaluate(async () => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const button = document.activeElement.getBoundingClientRect();
      const bar = document.querySelector(".save-bar").getBoundingClientRect();
      return button.top >= 0 && button.bottom <= bar.top + 1;
    });
    assert.ok(visible, `position ${i + 1}`);
  }
});

test("damaged settings show the default list", async () => {
  await browser.worker.evaluate(() => chrome.storage.sync.set({links: [null], linkPrefs: "x"}));
  const page = await openOptions();
  assert.equal(await page.locator(".link-row").count(), 15);
});

test("a load error blocks saving, so that real settings are not overwritten", async () => {
  const page = await openOptions(() => {
    chrome.storage.sync.get = (keys, callback) => {
      Object.defineProperty(chrome.runtime, "lastError", {configurable: true, value: {message: "test"}});
      callback(undefined);
      Object.defineProperty(chrome.runtime, "lastError", {configurable: true, value: undefined});
    };
  });
  const message = "Einstellungen konnten nicht geladen werden. Bitte die Seite neu laden.";
  await expectStatus(page, message);
  await clickName(page, "Bing Maps");
  await expectStatus(page, message);
  assert.ok(await page.isDisabled("#save-button"));
});

test("a save error is shown and the changes stay unsaved", async () => {
  const page = await openOptions(() => {
    chrome.storage.sync.set = (items, callback) => {
      Object.defineProperty(chrome.runtime, "lastError", {configurable: true, value: {message: "test"}});
      callback();
      Object.defineProperty(chrome.runtime, "lastError", {configurable: true, value: undefined});
    };
  });
  await clickName(page, "Bing Maps");
  await page.click("#save-button");
  await expectStatus(page, "Speichern fehlgeschlagen. Bitte in einer Minute erneut versuchen.");
  await page.reload();
  assert.equal(page.warnings, 1);
});

test("a second tab takes over what the first one saves", async () => {
  const first = await openOptions();
  const second = await openOptions();
  await clickName(first, "Bing Maps");
  await save(first);
  await second.waitForFunction(() => document.querySelectorAll(".link-row input:not(:checked)").length === 1);
  await clickName(second, "Dual Maps");
  await save(second);
  assert.deepEqual((await disabledIds()).sort(), ["bing_maps", "dual_maps"]);
});

test("a second tab with unsaved changes keeps them and warns", async () => {
  const first = await openOptions();
  const second = await openOptions();
  await clickName(second, "GeoHack");
  await clickName(first, "SunCalc");
  await save(first);
  await expectStatus(
    second,
    "In einem anderen Tab wurde gespeichert. Speichern überschreibt das, Neuladen übernimmt es."
  );
  assert.equal(await box(second, "GeoHack").isChecked(), false);
});
