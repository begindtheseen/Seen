// Great-circle miles between two points, with no place data behind it, so the browser can use it
// (lib/geo/usPlaces.js carries the whole US places table).
export function distanceMiles(a, b) {
  const rad = (d) => (Number(d) * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * 3958.7613 * Math.asin(Math.min(1, Math.sqrt(h)))
}
