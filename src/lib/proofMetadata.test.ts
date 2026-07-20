import {
  MIN_SIGNATURE_BBOX_DIAGONAL,
  MIN_SIGNATURE_PATH_LENGTH,
  MIN_SIGNATURE_STROKE_COUNT,
  computeSignatureMetrics,
  isSignatureQualityAcceptable,
} from './proofMetadata';

// These thresholds mirror courier_finalize_proof_upload()'s server-side
// re-check (supabase/schema.sql) by design — see docs/BUSINESS_RULES.md.
// Pinning the constants themselves means a future accidental change here
// shows up as a failing assertion, not just a silent divergence from the
// server the client-side check is supposed to mirror.
describe('signature quality thresholds', () => {
  it('match the documented server-mirrored values', () => {
    expect(MIN_SIGNATURE_STROKE_COUNT).toBe(1);
    expect(MIN_SIGNATURE_PATH_LENGTH).toBe(60);
    expect(MIN_SIGNATURE_BBOX_DIAGONAL).toBe(40);
  });
});

describe('computeSignatureMetrics', () => {
  it('returns all-zero metrics for no strokes', () => {
    const metrics = computeSignatureMetrics([]);
    expect(metrics).toEqual({ strokeCount: 0, pathLength: 0, bboxWidth: 0, bboxHeight: 0 });
  });

  it('counts strokes and computes path length / bounding box for a single straight stroke', () => {
    // A single stroke from (0,0) to (100,0) — a straight horizontal line.
    const metrics = computeSignatureMetrics(['M0,0 L100,0']);
    expect(metrics.strokeCount).toBe(1);
    expect(metrics.pathLength).toBeCloseTo(100);
    expect(metrics.bboxWidth).toBeCloseTo(100);
    expect(metrics.bboxHeight).toBeCloseTo(0);
  });

  it('aggregates path length and bounding box across multiple strokes', () => {
    const metrics = computeSignatureMetrics(['M0,0 L50,0', 'M0,0 L0,80']);
    expect(metrics.strokeCount).toBe(2);
    expect(metrics.pathLength).toBeCloseTo(130); // 50 + 80
    expect(metrics.bboxWidth).toBeCloseTo(50);
    expect(metrics.bboxHeight).toBeCloseTo(80);
  });
});

describe('isSignatureQualityAcceptable', () => {
  it('rejects a signature with no strokes', () => {
    expect(isSignatureQualityAcceptable({ strokeCount: 0, pathLength: 0, bboxWidth: 0, bboxHeight: 0 })).toBe(false);
  });

  it('rejects a signature below the minimum path length even with strokes and a large bounding box', () => {
    expect(
      isSignatureQualityAcceptable({ strokeCount: 1, pathLength: 10, bboxWidth: 100, bboxHeight: 100 })
    ).toBe(false);
  });

  it('rejects a signature below the minimum bounding-box diagonal even with enough path length', () => {
    // A tiny scribble could rack up path length while barely moving.
    expect(
      isSignatureQualityAcceptable({ strokeCount: 1, pathLength: 100, bboxWidth: 5, bboxHeight: 5 })
    ).toBe(false);
  });

  it('accepts a signature that clears all three thresholds', () => {
    expect(
      isSignatureQualityAcceptable({ strokeCount: 1, pathLength: 100, bboxWidth: 50, bboxHeight: 50 })
    ).toBe(true);
  });

  it('accepts a signature exactly at the documented boundary values', () => {
    // bbox diagonal of a 40-width, 0-height box is exactly 40.
    expect(
      isSignatureQualityAcceptable({
        strokeCount: MIN_SIGNATURE_STROKE_COUNT,
        pathLength: MIN_SIGNATURE_PATH_LENGTH,
        bboxWidth: MIN_SIGNATURE_BBOX_DIAGONAL,
        bboxHeight: 0,
      })
    ).toBe(true);
  });
});
