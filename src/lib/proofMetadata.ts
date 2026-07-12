import * as Crypto from 'expo-crypto';

import { SignatureQualityMetrics } from './courierQueries';

// SHA-256 over the base64-encoded image content (not the raw binary bytes —
// expo-crypto's digestStringAsync always hashes a UTF-8 string, so this
// hashes the base64 text representation, which is still deterministic for
// identical images). Stored for a future exact-duplicate-detection feature;
// no duplicate detection is implemented this phase — see docs/ROADMAP.md.
// Returns null on any failure rather than throwing — a missing hash is
// treated as "not supplied" by the server, never a hard error for the user.
//
// Takes the base64 payload directly (no leading `data:...;base64,` prefix)
// rather than a Blob — callers already have it on hand (from
// expo-file-system's readAsStringAsync, or split out of a data: URI), and
// this avoids a second, less-reliable Blob->base64 round trip.
export async function computeImageHash(base64: string): Promise<string | null> {
  try {
    const hash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, base64, {
      encoding: Crypto.CryptoEncoding.HEX,
    });
    return hash.toLowerCase();
  } catch {
    return null;
  }
}

// Mirrors the server-side thresholds in courier_finalize_proof_upload() —
// see supabase/schema.sql. Client-side evaluation is a UX convenience
// (immediate feedback before attempting an upload); the server independently
// re-checks the same thresholds and never trusts a client "this is fine"
// flag.
export const MIN_SIGNATURE_STROKE_COUNT = 1;
export const MIN_SIGNATURE_PATH_LENGTH = 60;
export const MIN_SIGNATURE_BBOX_DIAGONAL = 40;

function parsePoints(path: string): Array<[number, number]> {
  const matches = path.match(/-?\d+(\.\d+)?,-?\d+(\.\d+)?/g) ?? [];
  return matches.map((pair) => {
    const [x, y] = pair.split(',').map(Number);
    return [x, y] as [number, number];
  });
}

// Computes stroke count / total path length / bounding box from the raw SVG
// path strings SignatureCaptureModal builds while the user draws (each
// completed stroke is one "M x,y L x,y L x,y ..." string).
export function computeSignatureMetrics(paths: string[]): SignatureQualityMetrics {
  let pathLength = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const path of paths) {
    const points = parsePoints(path);
    for (const [x, y] of points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    for (let i = 1; i < points.length; i++) {
      const [x1, y1] = points[i - 1];
      const [x2, y2] = points[i];
      pathLength += Math.hypot(x2 - x1, y2 - y1);
    }
  }

  const hasPoints = minX !== Infinity;

  return {
    strokeCount: paths.length,
    pathLength,
    bboxWidth: hasPoints ? maxX - minX : 0,
    bboxHeight: hasPoints ? maxY - minY : 0,
  };
}

export function isSignatureQualityAcceptable(metrics: SignatureQualityMetrics): boolean {
  const diagonal = Math.hypot(metrics.bboxWidth, metrics.bboxHeight);
  return (
    metrics.strokeCount >= MIN_SIGNATURE_STROKE_COUNT &&
    metrics.pathLength >= MIN_SIGNATURE_PATH_LENGTH &&
    diagonal >= MIN_SIGNATURE_BBOX_DIAGONAL
  );
}
