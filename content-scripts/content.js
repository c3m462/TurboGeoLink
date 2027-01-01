// Isolated-world content script. Watches the DOM for Leaflet result popups
// on overpass-turbo.eu and appends configurable map-service links to them.
// otResolveLinks / otReadStoredPrefs / otBuildUrl come from
// shared/default-links.js (loaded before this file).
(function () {
  // ---- link configuration (loaded up front, refreshed when options change) ---
  let cachedLinks = null;

  function loadLinks(callback) {
    try {
      chrome.storage.sync.get({linkPrefs: null, links: null}, (data) => {
        if (chrome.runtime.lastError) {
          console.warn("Turbo GeoLinks:", chrome.runtime.lastError.message);
        } else {
          cachedLinks = otResolveLinks(otReadStoredPrefs(data));
        }
        callback?.(cachedLinks || otResolveLinks(null));
      });
    } catch (err) {
      // The extension was reloaded while this tab stayed open, so chrome.* is
      // gone. Keep working with what we know instead of showing no links.
      callback?.(cachedLinks || otResolveLinks(null));
    }
  }

  function withLinks(callback) {
    if (cachedLinks) callback(cachedLinks);
    else loadLinks(callback);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && (changes.linkPrefs || changes.links)) loadLinks();
  });
  loadLinks();

  // ---- coordinate extraction -------------------------------------------------
  function getLatLonFromPopup(contentNode) {
    const {otLat, otLon} = contentNode.dataset;
    if (otLat !== undefined && otLon !== undefined) {
      const lat = parseFloat(otLat);
      const lon = parseFloat(otLon);
      if (!Number.isNaN(lat) && !Number.isNaN(lon)) return {lat, lon};
    }
    // fallback: nodes render a "geo:" link directly in the popup text
    const geoLink = contentNode.querySelector('a[href^="geo:"]');
    if (geoLink) {
      const match = geoLink.getAttribute("href").match(/^geo:(-?[0-9.]+(?:e-?[0-9]+)?),(-?[0-9.]+(?:e-?[0-9]+)?)/i);
      if (match) {
        const lat = parseFloat(match[1]);
        const lon = parseFloat(match[2]);
        if (!Number.isNaN(lat) && !Number.isNaN(lon)) return {lat, lon};
      }
    }
    return null;
  }

  // ---- list building ---------------------------------------------------------
  // defense-in-depth: only ever emit http(s) links, even though every template
  // is code-defined and coordinates are parsed as numbers
  function isSafeHttpUrl(url) {
    return /^https?:\/\//i.test(url);
  }

  function buildLinksList(latlon, links) {
    const list = document.createElement("ul");
    list.className = "ot-extra-links";
    links
      .filter((link) => link.enabled)
      .forEach((link) => {
        const url = otBuildUrl(link.urlTemplate, latlon);
        if (!isSafeHttpUrl(url)) return;
        const li = document.createElement("li");
        const a = document.createElement("a");
        a.href = url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = link.label;
        li.appendChild(a);
        list.appendChild(li);
      });
    return list;
  }

  // ---- popup handling --------------------------------------------------------
  function hasLinks(contentNode) {
    return contentNode.querySelector(".ot-extra-links") !== null;
  }

  function processPopupContent(contentNode) {
    if (hasLinks(contentNode)) return;

    const latlon = getLatLonFromPopup(contentNode);
    if (!latlon) return; // no coordinate available (e.g. click on a bare line/polygon edge)

    withLinks((links) => {
      if (!links.some((link) => link.enabled)) return;
      // guard against the popup being torn down, or already handled by a second
      // call, before storage resolved
      if (!contentNode.isConnected || hasLinks(contentNode)) return;
      contentNode.appendChild(buildLinksList(latlon, links));
      // Leaflet sized and positioned the popup before the list existed;
      // page-world.js listens for this and lets Leaflet do it again.
      contentNode.dispatchEvent(new Event("ot-links-added"));
    });
  }

  function scanNode(node) {
    if (!(node instanceof Element)) return;
    if (node.matches(".leaflet-popup-content")) processPopupContent(node);
    node.querySelectorAll?.(".leaflet-popup-content").forEach(processPopupContent);
  }

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      mutation.addedNodes.forEach(scanNode);
    }
    watchPopupPane();
  });

  // Leaflet puts popups directly into its popup pane. Watching only that pane
  // avoids being called for every one of the thousands of map elements a large
  // result adds. Until the pane exists, watch the whole page.
  let watchingPane = false;
  function watchPopupPane() {
    if (watchingPane) return;
    const pane = document.querySelector(".leaflet-popup-pane");
    if (!pane) return;
    watchingPane = true;
    observer.disconnect();
    observer.observe(pane, {childList: true});
    // popups that were already open before the pane was being watched
    pane.querySelectorAll(".leaflet-popup-content").forEach(processPopupContent);
  }

  observer.observe(document.body, {childList: true, subtree: true});
  watchPopupPane();
})();
