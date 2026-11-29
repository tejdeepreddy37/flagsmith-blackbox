import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { BlackBoxSnapshot } from './types.js';

/**
 * Zod Schema definitions for BlackBox Snapshot v1.0.0.
 * Enforces strict validation, integrity checking, and serialization safety.
 */

export const BlackBoxFlagSchema = z.object({
  id: z.number().optional(),
  name: z.string().min(1),
  enabled: z.boolean(),
  value: z.any(),
  type: z.string().optional(),
  variant: z.string().nullable().optional(),
  reason: z.string().optional(),
});

export const BlackBoxIdentityContextSchema = z.object({
  identifier: z.string().min(1),
  traits: z.record(z.string(), z.any()),
  evaluatedSegments: z.array(z.string()).optional(),
});

export const BlackBoxEnvironmentMetaSchema = z.object({
  keyPrefix: z.string(),
  name: z.string().optional(),
  projectId: z.union([z.number(), z.string()]).optional(),
});

export const BlackBoxSourceMetaSchema = z.object({
  capturedBy: z.enum(['cli', 'sdk-middleware', 'test-harness']),
  clientVersion: z.string(),
  flagsmithApiUrl: z.string(),
  sdkPackage: z.string().optional(),
  nodeVersion: z.string().optional(),
  platform: z.string().optional(),
  captureDurationMs: z.number().optional(),
});

export const BlackBoxEvaluationPayloadSchema = z.object({
  mode: z.enum(['environment', 'identity']),
  identity: BlackBoxIdentityContextSchema.optional(),
  flags: z.array(BlackBoxFlagSchema),
  rawFlags: z.array(z.any()),
});

export const BlackBoxSnapshotSchema = z.object({
  schemaVersion: z.literal('1.0.0'),
  id: z.string().regex(/^snap_[a-zA-Z0-9_\-]+$/),
  createdAt: z.string().datetime(),
  description: z.string().optional(),
  environment: BlackBoxEnvironmentMetaSchema,
  source: BlackBoxSourceMetaSchema,
  evaluation: BlackBoxEvaluationPayloadSchema,
  redactions: z.array(z.string()),
  checksum: z.string().regex(/^[a-f0-9]{64}$/),
});

/**
 * Recursively canonicalizes an object by sorting all keys at every level.
 * Guarantees that JSON.stringify produces identical outputs for structurally equivalent objects.
 */
function canonicalize(obj: any): any {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(canonicalize);
  const sorted: Record<string, any> = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = canonicalize(obj[key]);
  }
  return sorted;
}

/**
 * Computes a deterministic SHA-256 checksum of the evaluation payload.
 * Normalizes JSON keys recursively before hashing to guarantee repeatable verification.
 * 
 * NOTE ON TRUST & SECURITY:
 * This checksum provides data integrity verification to detect accidental corruption or manual
 * file tampering. It is NOT an asymmetric cryptographic signature (PKI/PGP), meaning
 * anyone with write access to the filesystem can compute a new checksum. It is designed
 * to protect against accidental edits and corruption in transit.
 */
export function computeSnapshotChecksum(evaluation: unknown): string {
  const normalizedJson = JSON.stringify(canonicalize(evaluation));
  return createHash('sha256').update(normalizedJson).digest('hex');
}

/**
 * Validates a snapshot against schema and verifies cryptographic checksum integrity.
 */
export function validateSnapshot(data: unknown): { valid: boolean; snapshot?: BlackBoxSnapshot; errors?: string[] } {
  const result = BlackBoxSnapshotSchema.safeParse(data);
  if (!result.success) {
    return {
      valid: false,
      errors: result.error.issues.map((e: z.ZodIssue) => `${e.path.join('.')}: ${e.message}`),
    };
  }

  const snapshot = result.data as BlackBoxSnapshot;
  const expectedChecksum = computeSnapshotChecksum(snapshot.evaluation);

  if (snapshot.checksum !== expectedChecksum) {
    return {
      valid: false,
      errors: [`Checksum mismatch: Expected ${expectedChecksum}, got ${snapshot.checksum}. Snapshot has been tampered with or corrupted.`],
    };
  }

  return { valid: true, snapshot };
}
