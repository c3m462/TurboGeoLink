// Popup on the real overpass-turbo.eu page, so that changes of that page are
// noticed too. Needs network, but only that page itself is loaded: the answer
// of the Overpass server comes from this file, and every other server (status
// query, map tiles) is blocked. See "Tests" in README.md.
const test = require("node:test");
const assert = require("node:assert/strict");
const {startBrowser} = require("./helper.js");

const CENTER = [52.5175, 13.39];
const BENCH = [52.5179, 13.3907];
const BUILDING = [52.5171, 13.3893];
const MANY_TAGS = [52.5175, 13.3915];

// invented objects around CENTER
function overpassAnswer() {
  const [lat, lon] = BUILDING;
  const corners = [[-1, -1], [-1, 1], [1, 1], [1, -1]].map(([y, x], i) => ({
    type: "node", id: 10 + i, lat: lat + y * 0.0002, lon: lon + x * 0.0003
  }));
  const manyTags = Object.fromEntries(Array.from({length: 40}, (_, i) => [`test_key_${i}`, `value ${i}`]));
  return {
    version: 0.6,
    generator: "test",
    osm3s: {timestamp_osm_base: "2026-01-01T00:00:00Z", copyright: "test"},
    elements: [
      {type: "node", id: 1, lat: BENCH[0], lon: BENCH[1], tags: {amenity: "bench"}},
      {type: "node", id: 2, lat: MANY_TAGS[0], lon: MANY_TAGS[1], tags: manyTags},
      {type: "way", id: 3, nodes: [10, 11, 12, 13, 10], tags: {building: "yes", name: "Testhaus"}},
      ...corners
    ]
  };
}

let browser;
let page;
test.before(async () => {
  browser = await startBrowser();
  const {context} = browser;
  // the last matching route wins
  await context.route((url) => /^https?:$/.test(url.protocol) && url.host !== "overpass-turbo.eu", (route) =>
    route.abort()
  );
  await context.route(/\/interpreter(\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      headers: {"access-control-allow-origin": "*"},
      body: JSON.stringify(overpassAnswer())
    })
  );

  page = await context.newPage();
  // get hold of the page's map, to place clicks and to check positions
  await page.addInitScript(() => {
    let leaflet;
    Object.defineProperty(window, "L", {
      configurable: true,
      get: () => leaflet,
      set(value) {
        leaflet = value;
        const timer = setInterval(() => {
          if (!value.Map) return;
          clearInterval(timer);
          value.Map.addInitHook(function () {
            window.testMap ??= this;
          });
        }, 0);
      }
    });
  });
  const query = encodeURIComponent("[out:json];node(1);out;");
  await page.goto(`https://overpass-turbo.eu/?Q=${query}&C=${encodeURIComponent([...CENTER, 17].join(";"))}`);
  await page.waitForFunction(() => window.testMap && window.L.Popup.prototype.__otPatched, null, {timeout: 30000});
  await page.getByText("Run", {exact: true}).first().click();
  await page.waitForFunction(() => document.querySelectorAll(".leaflet-overlay-pane path").length >= 3, null, {
    timeout: 30000
  });
});
test.after(() => browser?.close());
test.beforeEach(() => browser.worker.evaluate(() => chrome.storage.sync.clear()));

// Shows the object at the given place of the map (0..1) and clicks on it.
async function openPopup(latlon, {width = 1280, height = 650, at = [0.5, 0.5]} = {}) {
  await page.evaluate(() => window.testMap.closePopup());
  await page.locator(".leaflet-popup").waitFor({state: "detached"}); // Leaflet fades it out
  await page.setViewportSize({width, height});
  const point = await page.evaluate(
    async ([target, [fx, fy]]) => {
      const map = window.testMap;
      map.invalidateSize({animate: false});
      map.setView(target, 17, {animate: false});
      const size = map.getSize();
      map.panBy([size.x * (0.5 - fx), size.y * (0.5 - fy)], {animate: false});
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const inMap = map.latLngToContainerPoint(target);
      const rect = map.getContainer().getBoundingClientRect();
      const [x, y] = [rect.x + inMap.x, rect.y + inMap.y];
      const hit = document.elementFromPoint(x, y);
      return {x, y, hit: hit && `${hit.tagName} ${hit.getAttribute("class")}`};
    },
    [latlon, at]
  );
  assert.match(String(point.hit), /leaflet-interactive/, `nothing to click at ${at}`);
  await page.mouse.click(point.x, point.y);
  const popup = page.locator(".leaflet-popup-content");
  await popup.locator(".ot-extra-links").waitFor({timeout: 5000});
  // wait until Leaflet has finished moving the map
  await page.waitForFunction(() => {
    const {x, y} = document.querySelector(".leaflet-popup").getBoundingClientRect();
    const now = `${x}|${y}`;
    const same = window.testLast === now ? (window.testSame || 0) + 1 : 0;
    window.testLast = now;
    window.testSame = same;
    return same > 20;
  });
  return popup;
}

const coordinates = (href) => href.match(/-?\d+\.\d+/g).map(Number);
const near = (actual, expected) => Math.abs(actual - expected) < 0.00002;
const linkHref = (popup, name) => popup.getByRole("link", {name, exact: true}).getAttribute("href");

// What a user could not see or click in the open popup; empty if all is well.
function findDefects() {
  const content = document.querySelector(".leaflet-popup-content");
  const popup = content.closest(".leaflet-popup");
  const map = window.testMap.getContainer().getBoundingClientRect();
  const box = popup.getBoundingClientRect();
  const defects = [];
  const isOnTop = (element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + Math.min(20, rect.width / 2), rect.y + rect.height / 2);
    return element.contains(hit);
  };
  if (box.left < map.left - 1 || box.top < map.top - 1 || box.right > map.right + 1 || box.bottom > map.bottom + 1) {
    defects.push("popup sticks out of the map");
  }
  if (content.scrollWidth > content.clientWidth) defects.push("content is cut off on the right");
  if (!isOnTop(popup.querySelector(".leaflet-popup-close-button"))) defects.push("close button covered");
  if (!isOnTop(content.firstElementChild)) defects.push("title covered");
  for (const link of content.querySelectorAll(".ot-extra-links a")) {
    link.scrollIntoView({block: "nearest"});
    if (!isOnTop(link)) defects.push(`link covered: ${link.textContent}`);
  }
  content.scrollTop = 0;
  return defects;
}

// Away from the middle of the map, so that its centre is not mistaken for the
// right position.
const OFF_CENTRE = {at: [0.6, 0.6]};

test("a point gets all 15 links with its own position", async () => {
  const popup = await openPopup(BENCH, OFF_CENTRE);
  const links = await popup.locator(".ot-extra-links a").evaluateAll((all) =>
    all.map(({href, target, rel}) => ({href, target, rel}))
  );
  assert.equal(links.length, 15);
  for (const link of links) {
    assert.match(link.href, /^https:\/\//);
    assert.equal(link.target, "_blank");
    assert.equal(link.rel, "noopener noreferrer");
  }
  const found = coordinates(await linkHref(popup, "Google Maps"));
  assert.ok(found.some((n) => near(n, BENCH[0])) && found.some((n) => near(n, BENCH[1])), String(found));
});

test("an area gets the clicked position, not its centre", async () => {
  const clicked = [BUILDING[0] + 0.0001, BUILDING[1] + 0.00015];
  const popup = await openPopup(clicked, OFF_CENTRE);
  const found = coordinates(await linkHref(popup, "Google Maps"));
  assert.ok(found.some((n) => near(n, clicked[0])) && found.some((n) => near(n, clicked[1])), String(found));
});

test("links are added once, also when a popup is opened again", async () => {
  for (let i = 0; i < 3; i++) {
    const popup = await openPopup(BENCH);
    assert.equal(await popup.locator(".ot-extra-links").count(), 1);
  }
});

for (const [width, height] of [[1280, 650], [1920, 1080], [700, 500]]) {
  test(`popup is fully visible at ${width}x${height}`, async () => {
    const places = [[0.5, 0.15], [0.5, 0.5], [0.5, 0.9], [0.25, 0.5], [0.95, 0.75]];
    for (const at of places) {
      await openPopup(BENCH, {width, height, at});
      assert.deepEqual(await page.evaluate(findDefects), [], `object at ${at}`);
    }
  });
}

test("a popup higher than the map scrolls and shows every link", async () => {
  for (const [width, height] of [[1280, 650], [700, 500]]) {
    const popup = await openPopup(MANY_TAGS, {width, height});
    assert.ok(await popup.evaluate((element) => element.scrollHeight > element.clientHeight));
    assert.deepEqual(await page.evaluate(findDefects), [], `${width}x${height}`);
  }
});

test("saved settings take effect without reloading the page", async () => {
  await browser.worker.evaluate(() =>
    chrome.storage.sync.set({linkPrefs: [{id: "wikimapia", enabled: true}, {id: "google", enabled: false}]})
  );
  await page.waitForTimeout(300); // the page is told about the change asynchronously
  const popup = await openPopup(BENCH);
  const names = await popup.locator(".ot-extra-links a").allInnerTexts();
  assert.equal(names.length, 14);
  assert.equal(names[0], "Wikimapia");
  assert.ok(!names.includes("Google Maps"));
});
