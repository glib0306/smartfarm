// Farm map geometry helpers. Map units are pixels of the bird's-eye farm photo (x right, y down).
// Polygons are stored as text 'x,y;x,y;...' (MySQL 5.6 has no JSON columns); fields are quadrilaterals TL, TR, BR, BL.

function parse(text) {
  if (!text) return null;
  var pts = String(text).split(';').map(function (p) { return p.split(',').map(Number); })
    .filter(function (p) { return p.length === 2 && isFinite(p[0]) && isFinite(p[1]); });
  return pts.length >= 3 ? pts : null;
}

function format(points) {
  return points.map(function (p) { return Math.round(p[0] * 10) / 10 + ',' + Math.round(p[1] * 10) / 10; }).join(';');
}

function centroid(points) {
  var x = 0, y = 0;
  points.forEach(function (p) { x += p[0]; y += p[1]; });
  return [x / points.length, y / points.length];
}

function bilinear(q, u, v) {
  var top = [q[0][0] + (q[1][0] - q[0][0]) * u, q[0][1] + (q[1][1] - q[0][1]) * u];
  var bottom = [q[3][0] + (q[2][0] - q[3][0]) * u, q[3][1] + (q[2][1] - q[3][1]) * u];
  return [top[0] + (bottom[0] - top[0]) * v, top[1] + (bottom[1] - top[1]) * v];
}

function dist(a, b) { return Math.sqrt(Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2)); }

function contains(points, x, y) {
  var inside = false;
  for (var i = 0, j = points.length - 1; i < points.length; j = i++) {
    var xi = points[i][0], yi = points[i][1], xj = points[j][0], yj = points[j][1];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Polygon of a field row: the traced boundary, or the x/y/w/h rectangle for fields without one.
function fieldPolygon(f) {
  return parse(f.boundary) || [[f.x, f.y], [f.x + f.w, f.y], [f.x + f.w, f.y + f.h], [f.x, f.y + f.h]];
}

function fieldCenter(f) {
  var c = centroid(fieldPolygon(f));
  return { x: Math.round(c[0] * 10) / 10, y: Math.round(c[1] * 10) / 10 };
}

module.exports = { parse: parse, format: format, centroid: centroid, bilinear: bilinear, dist: dist, contains: contains,
  fieldPolygon: fieldPolygon, fieldCenter: fieldCenter };
