// Leaflet 1.9.4 finishes an animated zoom on a timer (_onZoomTransitionEnd). When the map is removed before the timer
// fires (the page is left, a tab is switched, the panel resizes during the zoom), the map pane is already gone and Leaflet
// throws "Cannot read properties of undefined (reading '_leaflet_pos')". Found by the UI test (server/tests/ui_test.ts).
// Imported once by every module that makes a Leaflet map; the end of a zoom on a removed map is skipped.
import L from 'leaflet';

/* eslint-disable @typescript-eslint/no-explicit-any */
const proto = L.Map.prototype as any;
if (!proto.__sfZoomEndGuard) {
  const end = proto._onZoomTransitionEnd;
  proto._onZoomTransitionEnd = function guarded(this: any, ...args: unknown[]) {
    if (!this._mapPane || !this._loaded) { this._animatingZoom = false; return undefined; }
    return end.apply(this, args);
  };
  proto.__sfZoomEndGuard = true;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export default L;
