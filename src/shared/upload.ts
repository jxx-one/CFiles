/**
 * Upload helpers shared by the Worker and the Vue client.
 *
 * This module must stay free of runtime dependencies beyond plain arithmetic
 * so it can be bundled into both environments.
 */

/** How the client should move bytes: direct to R2 (S3 API) or through the Worker. */
export type UploadTransport = 'presigned' | 'worker'

const MIB = 1024 * 1024

/**
 * Part size in bytes for a file of `size` bytes.
 *
 * R2 multipart uploads allow at most 10,000 parts. Dividing by 9,000 leaves
 * headroom and rounding the result up to a whole MiB keeps every part except
 * the last above R2's 5 MiB minimum; 8 MiB is the floor so small multipart
 * files still use reasonably sized parts.
 */
export function computePartSize(size: number): number {
  return Math.max(8 * MIB, Math.ceil(size / 9000 / MIB) * MIB)
}
