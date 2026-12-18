import { describe, expect, it } from 'vite-plus/test'

import {
  evaluateGeofence,
  formatLocationSummary,
  haversineDistanceMeters,
  parseLocationValue,
} from './geo.ts'

describe('GPS & Geofence utilities', () => {
  it('computes Haversine great-circle distance accurately', () => {
    const columbus = { latitude: 39.9612, longitude: -82.9988 }
    expect(haversineDistanceMeters(columbus, columbus)).toBe(0)

    // 1 degree of latitude is approximately 111.195 km
    const northOneDeg = { latitude: 40.9612, longitude: -82.9988 }
    const dist = haversineDistanceMeters(columbus, northOneDeg)
    expect(dist).toBeGreaterThan(111_000)
    expect(dist).toBeLessThan(111_400)
  })

  it('evaluates geofence inclusion and distance accurately', () => {
    const fence = { latitude: 39.9612, longitude: -82.9988, radiusMeters: 150, label: 'Yard A' }
    const inside = evaluateGeofence({ latitude: 39.9615, longitude: -82.9985 }, fence)
    expect(inside.inside).toBe(true)
    expect(inside.distanceMeters).toBeLessThanOrEqual(150)
    expect(inside.radiusMeters).toBe(150)

    const outside = evaluateGeofence({ latitude: 39.97, longitude: -82.9988 }, fence)
    expect(outside.inside).toBe(false)
    expect(outside.distanceMeters).toBeGreaterThan(150)
  })

  it('parses structured objects and coordinate strings while rejecting out-of-range coordinates', () => {
    expect(parseLocationValue(' 39.9612 , -82.9988 ')).toEqual({
      latitude: 39.9612,
      longitude: -82.9988,
    })
    expect(
      parseLocationValue({
        latitude: 39.9612,
        longitude: -82.9988,
        accuracyMeters: 4.5,
        capturedAt: '2026-12-13T10:00:00Z',
      }),
    ).toEqual({
      latitude: 39.9612,
      longitude: -82.9988,
      accuracyMeters: 4.5,
      capturedAt: '2026-12-13T10:00:00Z',
    })

    expect(parseLocationValue('95.0, 0.0')).toBeUndefined()
    expect(parseLocationValue({ latitude: 0, longitude: 181 })).toBeUndefined()
    expect(parseLocationValue({ latitude: Number.NaN, longitude: 0 })).toBeUndefined()
    expect(parseLocationValue('not-coords')).toBeUndefined()
    expect(parseLocationValue(null)).toBeUndefined()
  })

  it('formats location summaries to 5 decimal places', () => {
    expect(formatLocationSummary({ latitude: 39.9612, longitude: -82.9988 })).toBe(
      '39.96120, -82.99880',
    )
    expect(formatLocationSummary(undefined)).toBe('')
  })
})

it('uses the inclusive unrounded radius for geofence membership', () => {
  const center = { latitude: 0, longitude: 0 }
  const point = { latitude: 0.000903, longitude: 0 }
  expect(evaluateGeofence(point, { ...center, radiusMeters: 100 })).toEqual({
    inside: false,
    distanceMeters: 100,
    radiusMeters: 100,
  })
  const radiusMeters = haversineDistanceMeters(point, center)
  expect(evaluateGeofence(point, { ...center, radiusMeters }).inside).toBe(true)
})

it('omits invalid accuracy and preserves zero', () => {
  const point = { latitude: 0, longitude: 0 }
  for (const accuracyMeters of [-5, Infinity, NaN]) {
    expect(parseLocationValue({ ...point, accuracyMeters })).toStrictEqual(point)
  }
  expect(parseLocationValue({ ...point, accuracyMeters: 0 })).toStrictEqual({
    ...point,
    accuracyMeters: 0,
  })
})
