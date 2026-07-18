import { supabase } from './supabase';

// The private Supabase Storage bucket proof files live in. Never public —
// every read goes through a short-lived signed URL (getSignedProofUrl
// below), never a permanent public URL stored anywhere.
export const PROOF_BUCKET = 'delivery-proofs';

const SIGNED_URL_EXPIRY_SECONDS = 300; // 5 minutes

// In-memory, module-level cache — deliberately not persisted (a signed URL
// is only ever useful within the session that generated it, and there are
// at most ~11 proof files per delivery, so no eviction policy is needed).
// Avoids re-requesting a signed URL every time a review screen re-renders
// or the user scrolls a photo carousel; refreshed automatically once the
// cached URL is within SIGNED_URL_REFRESH_MARGIN_SECONDS of expiring.
const SIGNED_URL_REFRESH_MARGIN_SECONDS = 15;
const signedUrlCache = new Map<string, { url: string; expiresAtMs: number }>();

// Uploads directly to Storage using the caller's own authenticated session
// — governed by the "delivery_proofs_courier_insert" RLS policy on
// storage.objects (see supabase/schema.sql), not by anything client-side.
// The path must already be one courier_create_proof_upload() authorized.
//
// Accepts an ArrayBuffer as well as a Blob — photo uploads use ArrayBuffer
// (via src/lib/localFile.ts, reading the local file directly rather than
// through fetch().blob(), which is unreliable for local file:// URIs on
// Android); signature uploads still use a Blob (from a data: URI, which
// fetch().blob() handles fine).
export async function uploadProofFile(
  storagePath: string,
  data: Blob | ArrayBuffer,
  contentType: string
): Promise<{ error: string | null }> {
  const { error } = await supabase.storage.from(PROOF_BUCKET).upload(storagePath, data, {
    contentType,
    upsert: false,
  });

  return { error: error?.message ?? null };
}

// Short-lived signed URL for viewing a proof file — never a permanent
// public link. Storage's "delivery_proofs_select" RLS policy governs who
// can successfully generate one for a given path. Cached in-memory for the
// session; a cache hit costs nothing extra, a miss (or a near-expired
// entry) makes exactly one Storage request.
export async function getSignedProofUrl(
  storagePath: string,
  expiresInSeconds: number = SIGNED_URL_EXPIRY_SECONDS
): Promise<{ url: string | null; error: string | null }> {
  const cached = signedUrlCache.get(storagePath);
  if (cached && cached.expiresAtMs - SIGNED_URL_REFRESH_MARGIN_SECONDS * 1000 > Date.now()) {
    return { url: cached.url, error: null };
  }

  const { data, error } = await supabase.storage
    .from(PROOF_BUCKET)
    .createSignedUrl(storagePath, expiresInSeconds);

  if (data?.signedUrl) {
    signedUrlCache.set(storagePath, {
      url: data.signedUrl,
      expiresAtMs: Date.now() + expiresInSeconds * 1000,
    });
  }

  return { url: data?.signedUrl ?? null, error: error?.message ?? null };
}

// ---------------------------------------------------------------------------
// Phase 8: exception photos
// ---------------------------------------------------------------------------
//
// A separate private bucket from PROOF_BUCKET — an exception photo has a
// different lifecycle/visibility purpose than proof-of-delivery evidence,
// even though the upload/signed-URL mechanics are identical. See
// "delivery-exception-photos" in supabase/schema.sql.
export const EXCEPTION_PHOTO_BUCKET = 'delivery-exception-photos';

export async function uploadExceptionPhoto(
  storagePath: string,
  data: Blob | ArrayBuffer,
  contentType: string
): Promise<{ error: string | null }> {
  const { error } = await supabase.storage.from(EXCEPTION_PHOTO_BUCKET).upload(storagePath, data, {
    contentType,
    upsert: false,
  });

  return { error: error?.message ?? null };
}

export async function getSignedExceptionPhotoUrl(
  storagePath: string,
  expiresInSeconds: number = SIGNED_URL_EXPIRY_SECONDS
): Promise<{ url: string | null; error: string | null }> {
  const cached = signedUrlCache.get(`exception:${storagePath}`);
  if (cached && cached.expiresAtMs - SIGNED_URL_REFRESH_MARGIN_SECONDS * 1000 > Date.now()) {
    return { url: cached.url, error: null };
  }

  const { data, error } = await supabase.storage
    .from(EXCEPTION_PHOTO_BUCKET)
    .createSignedUrl(storagePath, expiresInSeconds);

  if (data?.signedUrl) {
    signedUrlCache.set(`exception:${storagePath}`, {
      url: data.signedUrl,
      expiresAtMs: Date.now() + expiresInSeconds * 1000,
    });
  }

  return { url: data?.signedUrl ?? null, error: error?.message ?? null };
}
