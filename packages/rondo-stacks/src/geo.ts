// Pure GPS & Geofence utilities for field-service and yard-management `location` fields.

export interface GeoPoint {
  readonly latitude: number
  readonly longitude: number
  readonly accuracyMeters?: number | undefined
  readonly capturedAt?: string | undefined
}

export interface GeofenceSpec {
  readonly latitude: number
  readonly longitude: number
  readonly radiusMeters: number
  readonly label?: string | undefined
}

export interface GeofenceCheckResult {
  readonly inside: boolean
  readonly distanceMeters: number
  readonly radiusMeters: number
}

const EARTH_RADIUS_METERS = 6_371_000

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180
}

/** Computes great-circle distance in meters between two WGS84 coordinates (Haversine). */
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

/** Evaluates whether a captured GPS coordinate lies within a configured yard/plant geofence. */
export function evaluateGeofence(point: GeoPoint, fence: GeofenceSpec): GeofenceCheckResult {
  const distanceMeters = Math.round(haversineDistanceMeters(point, fence))
  return {
    inside: distanceMeters <= fence.radiusMeters,
    distanceMeters,
    radiusMeters: fence.radiusMeters,
  }
}

function parseLocationObject(raw: Record<string, unknown>): GeoPoint | undefined {
  const lat = raw.latitude
  const lon = raw.longitude
  if (
    typeof lat !== 'number' ||
    typeof lon !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon)
  ) {
    return undefined
  }
  return {
    latitude: lat,
    longitude: lon,
    ...(typeof raw.accuracyMeters === 'number' ? { accuracyMeters: raw.accuracyMeters } : {}),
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
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    ? { latitude, longitude }
    : undefined
}

/** Parses a stored `location` field value (object or `"lat, lng"` string) into a `GeoPoint`. */
export function parseLocationValue(raw: unknown): GeoPoint | undefined {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    return parseLocationObject(raw as Record<string, unknown>)
  }
  return typeof raw === 'string' ? parseLocationString(raw) : undefined
}

/** Formats a captured GPS coordinate for operator display (`39.96120, -82.99880`). */
export function formatLocationSummary(point: GeoPoint | undefined): string {
  if (point === undefined) {
    return ''
  }
  return `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`
}
