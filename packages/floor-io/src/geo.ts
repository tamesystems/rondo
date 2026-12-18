// Pure WGS84 GPS coordinate parsing, Haversine distance, and yard/plant geofence evaluation.

/**
 * WGS84 geographic coordinate captured from a handheld or mobile device.
 * @public
 */
export interface GeoPoint {
  readonly latitude: number
  readonly longitude: number
  readonly accuracyMeters?: number | undefined
  readonly capturedAt?: string | undefined
}

/**
 * Circular yard or plant geofence centered at a WGS84 coordinate.
 * @public
 */
export interface GeofenceSpec {
  readonly latitude: number
  readonly longitude: number
  readonly radiusMeters: number
  readonly label?: string | undefined
}

/**
 * Result of checking whether a `GeoPoint` falls within a `GeofenceSpec`.
 * @public
 */
export interface GeofenceCheckResult {
  readonly inside: boolean
  readonly distanceMeters: number
  readonly radiusMeters: number
}

const EARTH_RADIUS_METERS = 6_371_000

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180
}

/**
 * Computes great-circle distance in meters between two WGS84 coordinates using the Haversine formula.
 * @public
 */
export function haversineDistanceMeters(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRadians(b.latitude - a.latitude)
  const dLon = toRadians(b.longitude - a.longitude)
  const lat1 = toRadians(a.latitude)
  const lat2 = toRadians(b.latitude)
  const sinLat = Math.sin(dLat / 2)
  const sinLon = Math.sin(dLon / 2)
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Evaluates whether a captured GPS coordinate lies within a configured yard or plant geofence.
 * @public
 */
export function evaluateGeofence(point: GeoPoint, fence: GeofenceSpec): GeofenceCheckResult {
  const distanceMeters = haversineDistanceMeters(point, fence)
  return {
    inside: distanceMeters <= fence.radiusMeters,
    distanceMeters: Math.round(distanceMeters),
    radiusMeters: fence.radiusMeters,
  }
}

function isValidCoordinates(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180
  )
}

function parseLocationObject(raw: Record<string, unknown>): GeoPoint | undefined {
  const lat = raw.latitude
  const lon = raw.longitude
  if (typeof lat !== 'number' || typeof lon !== 'number' || !isValidCoordinates(lat, lon)) {
    return undefined
  }
  const accuracyMeters = raw.accuracyMeters
  const hasAccuracy =
    typeof accuracyMeters === 'number' && Number.isFinite(accuracyMeters) && accuracyMeters >= 0
  return {
    latitude: lat,
    longitude: lon,
    ...(hasAccuracy ? { accuracyMeters } : {}),
    ...(typeof raw.capturedAt === 'string' ? { capturedAt: raw.capturedAt } : {}),
  }
}

function parseLocationString(raw: string): GeoPoint | undefined {
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(raw)
  if (!match?.[1] || !match[2]) {
    return undefined
  }
  const latitude = Number(match[1])
  const longitude = Number(match[2])
  return isValidCoordinates(latitude, longitude) ? { latitude, longitude } : undefined
}

/**
 * Parses a stored location value (structured object or `"lat, lng"` string) into a `GeoPoint`.
 * @public
 */
export function parseLocationValue(raw: unknown): GeoPoint | undefined {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return parseLocationObject(raw as Record<string, unknown>)
  }
  return typeof raw === 'string' ? parseLocationString(raw) : undefined
}

/**
 * Formats a captured GPS coordinate concisely for operator display (e.g. `39.96120, -82.99880`).
 * @public
 */
export function formatLocationSummary(point: GeoPoint | undefined): string {
  if (point === undefined) {
    return ''
  }
  return `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`
}
