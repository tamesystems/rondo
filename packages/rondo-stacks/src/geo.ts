// Pure GPS & Geofence utilities for field-service and yard-management `location` fields.
// Delegated to `@tamesystems/floor-io/geo`.

export {
  evaluateGeofence,
  formatLocationSummary,
  haversineDistanceMeters,
  parseLocationValue,
  type GeofenceCheckResult,
  type GeofenceSpec,
  type GeoPoint,
} from '@tamesystems/floor-io/geo'
