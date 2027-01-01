// Runs in the page's own JS context ("world": "MAIN" in manifest.json).
// overpass-turbo.eu exposes Leaflet globally as window.L. Every result popup
// is created via `L.popup(...).setLatLng(latlng).setContent(...)`, so hooking
// L.Popup.prototype.onAdd lets us read the exact coordinate Leaflet already
// computed for that popup (node position, or the clicked point on a
// line/polygon) without touching any network traffic.
(function () {
  // free space around the popup, so that the page's search box (top) and map
  // buttons (left) do not cover its title or links
  const PADDING_TOP = 50;
  const PADDING_LEFT = 50;
  const PADDING_MIN = 5;
  const MIN_CONTENT_HEIGHT = 120;

  // content.js appends the links after Leaflet has sized and positioned the
  // popup. Repeat Leaflet's own steps; popup.update() is no option, because it
  // resets the content and would remove the links again.
  function refitPopup(popup) {
    const map = popup._map;
    if (!map) return;
    const content = popup._contentNode;
    const container = popup._container;
    const mapSize = map.getSize();
    // Leaflet's attribution line lies above popups and would cover the last link
    const attributionHeight = map.attributionControl?.getContainer()?.offsetHeight || 0;
    const paddingBottom = Math.max(PADDING_MIN, attributionHeight);
    const frame = container.offsetHeight - content.offsetHeight + popup._tipContainer.offsetHeight;
    const limit = Math.max(MIN_CONTENT_HEIGHT, mapSize.y - PADDING_TOP - paddingBottom - frame);

    // content higher than the map gets a scrollbar; the page's limit is restored
    const pageLimit = popup.options.maxHeight;
    popup.options.maxHeight = pageLimit ? Math.min(pageLimit, limit) : limit;
    try {
      popup._updateLayout();
    } finally {
      popup.options.maxHeight = pageLimit;
    }
    // Leaflet measures the width before the scrollbar takes its share
    const scrollbarWidth = content.offsetWidth - content.clientWidth;
    if (scrollbarWidth > 0) {
      content.style.width = `${content.offsetWidth + scrollbarWidth}px`;
      popup._containerWidth = container.offsetWidth;
    }
    popup._updatePosition();

    // on narrow maps give up the free space on the left before the right edge
    const spareWidth = mapSize.x - container.offsetWidth - PADDING_MIN;
    const paddingLeft = Math.max(PADDING_MIN, Math.min(PADDING_LEFT, spareWidth));
    popup.options.autoPanPaddingTopLeft = [paddingLeft, PADDING_TOP];
    popup.options.autoPanPaddingBottomRight = [PADDING_MIN, paddingBottom];
    popup._autopanning = false; // otherwise Leaflet skips this second pan
    popup._adjustPan();
  }

  function patchLeafletPopup(L) {
    if (L.Popup.prototype.__otPatched) return;
    const originalOnAdd = L.Popup.prototype.onAdd;
    L.Popup.prototype.onAdd = function (map) {
      originalOnAdd.call(this, map);
      try {
        const latlng = this.getLatLng();
        if (latlng && this._contentNode) {
          this._contentNode.dataset.otLat = latlng.lat;
          this._contentNode.dataset.otLon = latlng.lng;
          this._contentNode.addEventListener(
            "ot-links-added",
            () => {
              try {
                refitPopup(this);
              } catch (err) {
                // Leaflet internals changed: the links still work, only the
                // popup may stick out of the map
                console.warn("Turbo GeoLinks:", err);
              }
            },
            {once: true}
          );
        }
      } catch (err) {
        // no coordinate available for this popup - the content script will
        // simply skip adding extra links for it
      }
    };
    L.Popup.prototype.__otPatched = true;
  }

  // Wait for Leaflet: often at first, then once per second, so that links also
  // appear when the page loads very slowly.
  const startedAt = Date.now();
  (function waitForLeaflet() {
    if (window.L?.Popup) patchLeafletPopup(window.L);
    else setTimeout(waitForLeaflet, Date.now() - startedAt < 30000 ? 50 : 1000);
  })();
})();
