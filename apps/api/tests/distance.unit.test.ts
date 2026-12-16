import { describe, expect, it } from 'vitest';
import {
  evaluateValidatedSegmentDistance,
  haversineMeters,
} from '../src/modules/tracking/tracking.service.js';

describe('Distance & Velocity Guard Unit Tests', () => {
  describe('haversineMeters', () => {
    it('returns 0 for identical coordinates and computes accurate symmetric distances', () => {
      expect(haversineMeters(23.0225, 72.5714, 23.0225, 72.5714)).toBe(0);

      // ~0.009 deg latitude in Ahmedabad is ~1,000 m
      const dForward = haversineMeters(23.02, 72.57, 23.029, 72.57);
      const dBackward = haversineMeters(23.029, 72.57, 23.02, 72.57);
      expect(dForward).toBeGreaterThan(990);
      expect(dForward).toBeLessThan(1010);
      expect(dForward).toBeCloseTo(dBackward, 6);
    });
  });

  describe('evaluateValidatedSegmentDistance', () => {
    const t0 = Date.parse('2026-12-16T10:00:00.000Z');

    it('returns stepDist 0 with no exclusion on the first point', () => {
      const res = evaluateValidatedSegmentDistance({
        prevLat: null,
        prevLng: null,
        prevRecordedAtMs: NaN,
        nextLat: 23.0225,
        nextLng: 72.5714,
        nextRecordedAtMs: t0,
      });

      expect(res).toEqual({ stepDist: 0, distanceExcluded: false });
    });

    it('accepts a normal 5-second transit step within speed and distance bounds', () => {
      // ~55 m north in 5s => ~40 km/h
      const res = evaluateValidatedSegmentDistance({
        prevLat: 23.02,
        prevLng: 72.57,
        prevRecordedAtMs: t0,
        nextLat: 23.0205,
        nextLng: 72.57,
        nextRecordedAtMs: t0 + 5_000,
      });

      expect(res.distanceExcluded).toBe(false);
      expect(res.stepDist).toBeGreaterThan(50);
      expect(res.stepDist).toBeLessThan(65);
    });

    it('excludes unrealistic teleport jumps exceeding max meters or implied speed', () => {
      // ~3.3 km in 5s => ~2,400 km/h
      const res = evaluateValidatedSegmentDistance({
        prevLat: 23.02,
        prevLng: 72.57,
        prevRecordedAtMs: t0,
        nextLat: 23.05,
        nextLng: 72.57,
        nextRecordedAtMs: t0 + 5_000,
      });

      expect(res.stepDist).toBe(0);
      expect(res.distanceExcluded).toBe(true);
      expect(res.excludeReason).toBe('unrealistic_teleport_jump');
      expect(res.jumpMeters).toBeGreaterThan(3000);
      expect(res.impliedKmh).toBeGreaterThan(130);
    });

    it('excludes segments with a telemetry gap exceeding 120 seconds', () => {
      const res = evaluateValidatedSegmentDistance({
        prevLat: 23.02,
        prevLng: 72.57,
        prevRecordedAtMs: t0,
        nextLat: 23.024,
        nextLng: 72.57,
        nextRecordedAtMs: t0 + 125_000,
      });

      expect(res.stepDist).toBe(0);
      expect(res.distanceExcluded).toBe(true);
      expect(res.excludeReason).toBe('telemetry_gap_exceeded');
    });

    it('excludes segments with zero or negative elapsed time (dt <= 0)', () => {
      const zeroDt = evaluateValidatedSegmentDistance({
        prevLat: 23.02,
        prevLng: 72.57,
        prevRecordedAtMs: t0,
        nextLat: 23.021,
        nextLng: 72.57,
        nextRecordedAtMs: t0,
      });
      expect(zeroDt).toMatchObject({
        stepDist: 0,
        distanceExcluded: true,
        impliedKmh: null,
        excludeReason: 'non_positive_dt',
      });

      const negativeDt = evaluateValidatedSegmentDistance({
        prevLat: 23.02,
        prevLng: 72.57,
        prevRecordedAtMs: t0,
        nextLat: 23.021,
        nextLng: 72.57,
        nextRecordedAtMs: t0 - 5_000,
      });
      expect(negativeDt).toMatchObject({
        stepDist: 0,
        distanceExcluded: true,
        impliedKmh: null,
        excludeReason: 'non_positive_dt',
      });
    });
  });
});
