// Run with: node --test tests/*.test.js   (no dependencies)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

// The shared file is a classic script, so evaluate it and pick out its globals.
const shared = vm.runInNewContext(
  `${read("shared/default-links.js")}
  ({
    OT_DEFAULT_LINKS, otResolveLinks, otToPrefs, otReadStoredPrefs,
    otFormatCoordinate,
    otWrapLongitude,
    otBuildUrl
  })`
);
// objects from the vm context have foreign prototypes; normalise for deepEqual
const plain = (value) => JSON.parse(JSON.stringify(value));
const urlOf = (id, lat, lon, now) =>
  shared.otBuildUrl(shared.OT_DEFAULT_LINKS.find((link) => link.id === id).urlTemplate, {lat, lon}, now);

test("coordinates never use exponent notation", () => {
  assert.equal(shared.otFormatCoordinate(0.0000001), "0.0000001");
  assert.equal(shared.otFormatCoordinate(-0.0000005), "-0.0000005");
  assert.equal(shared.otFormatCoordinate(-1e-9), "0");
  assert.equal(shared.otFormatCoordinate(0), "0");
  assert.equal(shared.otFormatCoordinate(100), "100");
  assert.equal(shared.otFormatCoordinate(52.5172095), "52.5172095");
  assert.equal(shared.otFormatCoordinate(13.391183912345678), "13.3911839");
});

test("longitudes on repeated world copies are wrapped", () => {
  assert.equal(shared.otFormatCoordinate(shared.otWrapLongitude(373.39)), "13.39");
  assert.equal(shared.otFormatCoordinate(shared.otWrapLongitude(-190)), "170");
  assert.equal(shared.otWrapLongitude(180), 180);
  assert.equal(shared.otWrapLongitude(-180), -180);
  assert.equal(shared.otWrapLongitude(13.3911839), 13.3911839);
});

test("every template yields a complete https URL", () => {
  for (const link of shared.OT_DEFAULT_LINKS) {
    const url = urlOf(link.id, -34.6037, -58.3816);
    assert.match(url, /^https:\/\//, link.id);
    assert.doesNotMatch(url, /[{}]/, link.id);
    assert.match(url, /34\.6037/, link.id);
    assert.match(url, /58\.3816/, link.id);
  }
});

test("hemispheres and date tokens", () => {
  assert.ok(urlOf("geohack", -34.6037, -58.3816).endsWith("params=34.6037_S_58.3816_W"));
  assert.ok(urlOf("geohack", 0.0000001, 0.0000001).endsWith("params=0.0000001_N_0.0000001_E"));
  assert.ok(
    urlOf("suncalc", 52.5, 13.4, new Date(2026, 0, 5, 7, 3)).endsWith("#/52.5,13.4,15/2026.01.05/07:03/1/3")
  );
});

test("link ids are unique", () => {
  const ids = shared.OT_DEFAULT_LINKS.map((link) => link.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("damaged stored settings fall back to the defaults", () => {
  const count = shared.OT_DEFAULT_LINKS.length;
  const damaged = [
    {links: [null]}, {links: [undefined, 5, "x", {}]}, {links: "x"},
    {linkPrefs: [null]}, {linkPrefs: {}}, {}, null
  ];
  for (const data of damaged) {
    assert.equal(shared.otResolveLinks(shared.otReadStoredPrefs(data)).length, count, JSON.stringify(data));
  }
});

test("order and on/off state survive, legacy format is migrated", () => {
  const prefs = [{id: "wikimapia", enabled: false}, {id: "gone", enabled: true}, {id: "google", enabled: true}];
  const resolved = shared.otResolveLinks(shared.otReadStoredPrefs({linkPrefs: prefs}));
  assert.deepEqual(plain(shared.otToPrefs(resolved)).slice(0, 2), [prefs[0], prefs[2]]);
  const legacy = shared.otReadStoredPrefs({links: [{id: "google", enabled: false, urlTemplate: "javascript:1"}, null]});
  assert.deepEqual(plain(legacy), [{id: "google", enabled: false}]);
});

test("every file referenced by manifest and options page exists", () => {
  const manifest = JSON.parse(read("manifest.json"));
  const files = [
    manifest.background.service_worker,
    manifest.options_ui.page,
    ...Object.values(manifest.icons),
    ...manifest.content_scripts.flatMap((entry) => [...(entry.js || []), ...(entry.css || [])])
  ];
  for (const file of files) assert.ok(fs.existsSync(path.join(root, file)), file);
  assert.deepEqual(manifest.permissions, ["storage"]);
});
