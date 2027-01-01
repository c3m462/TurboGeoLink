// OT_DEFAULT_LINKS, otResolveLinks, otToPrefs and otReadStoredPrefs come from
// shared/default-links.js (loaded before this file).
const linkListEl = document.getElementById("link-list");
const saveButtonEl = document.getElementById("save-button");
const statusEl = document.getElementById("status");
const moveStatusEl = document.getElementById("move-status");

let currentLinks = [];
let savedPrefs = "";
let statusTimer = null;
let loadFailed = false;
let saving = false;

function prefsKey() {
  return JSON.stringify(otToPrefs(currentLinks));
}

function hasUnsavedChanges() {
  return prefsKey() !== savedPrefs;
}

// kind: "" (success), "pending" or "error"
function showStatus(text, kind = "") {
  clearTimeout(statusTimer);
  statusEl.textContent = text;
  statusEl.className = kind;
}

function updatePendingStatus() {
  if (loadFailed) return; // keep the error visible
  if (hasUnsavedChanges()) showStatus("Nicht gespeicherte Änderungen", "pending");
  else showStatus("");
}

function createMoveButton(link, index, direction) {
  const up = direction < 0;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = up ? "↑" : "↓";
  button.title = up ? "Nach oben verschieben" : "Nach unten verschieben";
  button.setAttribute("aria-label", `${link.label} ${up ? "nach oben" : "nach unten"} verschieben`);
  button.disabled = up ? index === 0 : index === currentLinks.length - 1;
  button.addEventListener("click", () => moveLink(index, direction));
  return button;
}

function render() {
  linkListEl.innerHTML = "";
  currentLinks.forEach((link, index) => {
    const li = document.createElement("li");
    li.className = "link-row";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = link.enabled;
    checkbox.addEventListener("change", () => {
      link.enabled = checkbox.checked;
      updatePendingStatus();
    });

    const label = document.createElement("label");
    label.className = "link-label";
    label.append(checkbox, link.label);

    li.append(label, createMoveButton(link, index, -1), createMoveButton(link, index, 1));
    linkListEl.appendChild(li);
  });
}

function moveLink(index, direction) {
  const target = index + direction;
  if (target < 0 || target >= currentLinks.length) return;
  [currentLinks[index], currentLinks[target]] = [currentLinks[target], currentLinks[index]];
  render();

  // render() rebuilt the list: put the focus back on the moved link, on the
  // other arrow if this one is now disabled at the end of the list
  const [upButton, downButton] = linkListEl.children[target].querySelectorAll("button");
  const [wanted, other] = direction < 0 ? [upButton, downButton] : [downButton, upButton];
  (wanted.disabled ? other : wanted).focus();

  moveStatusEl.textContent = `${currentLinks[target].label}: Position ${target + 1} von ${currentLinks.length}`;
  updatePendingStatus();
}

function showLoaded(links) {
  loadFailed = false;
  saveButtonEl.disabled = false;
  currentLinks = links;
  savedPrefs = prefsKey();
  render();
  showStatus("");
}

function load() {
  chrome.storage.sync.get({linkPrefs: null, links: null}, (data) => {
    const error = chrome.runtime.lastError;
    showLoaded(otResolveLinks(error ? null : otReadStoredPrefs(data)));
    if (error) {
      // saving now would replace the user's real settings with the default list
      loadFailed = true;
      saveButtonEl.disabled = true;
      console.error("Turbo GeoLinks:", error.message);
      showStatus("Einstellungen konnten nicht geladen werden. Bitte die Seite neu laden.", "error");
    }
  });
}

function save() {
  // store only preferences (id + enabled, in order)
  const prefs = otToPrefs(currentLinks);
  saving = true;
  chrome.storage.sync.set({linkPrefs: prefs}, () => {
    saving = false;
    if (chrome.runtime.lastError) {
      console.error("Turbo GeoLinks:", chrome.runtime.lastError.message);
      showStatus("Speichern fehlgeschlagen. Bitte in einer Minute erneut versuchen.", "error");
      return;
    }
    savedPrefs = JSON.stringify(prefs);
    // drop the legacy full-object key; harmless if it stays, linkPrefs wins
    chrome.storage.sync.remove("links", () => void chrome.runtime.lastError);
    if (hasUnsavedChanges()) {
      updatePendingStatus(); // changed again while saving
      return;
    }
    showStatus("Gespeichert.");
    statusTimer = setTimeout(() => showStatus(""), 2000);
  });
}

saveButtonEl.addEventListener("click", save);
window.addEventListener("beforeunload", (event) => {
  if (loadFailed || !hasUnsavedChanges()) return;
  event.preventDefault();
  event.returnValue = true; // needed before Chrome 119
});
// Saved in another tab: show that state here too, otherwise the next save from
// this tab would undo it. Unsaved changes in this tab are kept, with a warning.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync" || !changes.linkPrefs || saving) return;
  const incoming = otResolveLinks(otReadStoredPrefs({linkPrefs: changes.linkPrefs.newValue}));
  const incomingPrefs = JSON.stringify(otToPrefs(incoming));
  if (incomingPrefs === savedPrefs && !loadFailed) return;

  if (loadFailed || !hasUnsavedChanges()) {
    showLoaded(incoming);
    return;
  }
  savedPrefs = incomingPrefs;
  if (hasUnsavedChanges()) {
    showStatus("In einem anderen Tab wurde gespeichert. Speichern überschreibt das, Neuladen übernimmt es.", "pending");
  } else {
    updatePendingStatus();
  }
});
load();
