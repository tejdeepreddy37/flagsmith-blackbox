import { randomBytes } from 'node:crypto';
import { FlagsmithClient } from '../adapter/flagsmith-client.js';
import { SnapshotStorage } from './storage.js';
import { computeSnapshotChecksum, validateSnapshot } from '../core/schema.js';
import type { BlackBoxConfig, BlackBoxSnapshot, BlackBoxEvaluationPayload } from '../core/types.js';

export interface CaptureOptions {
  config: BlackBoxConfig;
  environmentKey?: string;
  identity?: string;
  traits?: Record<string, any>;
  description?: string;
}

/**
 * Sanitizes traits and redacts sensitive keys matching blacklist patterns.
 */
export function sanitizeTraits(
  traits: Record<string, any>,
  redactPatterns: string[]
): { sanitized: Record<string, any>; redactedKeys: string[] } {
  const sanitized: Record<string, any> = {};
  const redactedKeys: string[] = [];

  for (const [key, val] of Object.entries(traits)) {
    const isSensitive = redactPatterns.some((pattern) => key.toLowerCase().includes(pattern.toLowerCase()));

    if (isSensitive) {
      sanitized[key] = '[REDACTED]';
      redactedKeys.push(key);
    } else {
      sanitized[key] = val;
    }
  }

  return { sanitized, redactedKeys };
}

/**
 * Generates an immutable, versioned BlackBox snapshot by querying Flagsmith.
 */
export async function captureSnapshot(options: CaptureOptions): Promise<{ snapshot: BlackBoxSnapshot; filepath: string }> {
  const envKey = options.environmentKey || options.config.environmentKey;
  if (!envKey) {
    throw new Error(
      'Environment key is required to capture from Flagsmith. Provide --key or set FLAGSMITH_ENVIRONMENT_KEY.'
    );
  }

  const client = new FlagsmithClient({
    apiUrl: options.config.flagsmithApiUrl,
    environmentKey: envKey,
  });

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
  const randSuffix = randomBytes(3).toString('hex');
  const snapshotId = `snap_${dateStr}_${randSuffix}`;

  let evaluationPayload: BlackBoxEvaluationPayload;
  const redactions: string[] = [];

  if (options.identity) {
    // Identity Evaluation Capture
    const rawTraits = options.traits || {};
    const { sanitized, redactedKeys } = sanitizeTraits(rawTraits, options.config.redactTraits);
    redactions.push(...redactedKeys);

    // Capture from Flagsmith identities endpoint
    const result = await client.getIdentityFlags(options.identity, rawTraits);

    evaluationPayload = {
      mode: 'identity',
      identity: {
        identifier: options.identity,
        traits: sanitized,
      },
      flags: result.flags,
      rawFlags: result.rawFlags,
    };
  } else {
    // Environment-level Flags Capture
    const result = await client.getEnvironmentFlags();

    evaluationPayload = {
      mode: 'environment',
      flags: result.flags,
      rawFlags: result.rawFlags,
    };
  }

  // Safe prefix: Never store full API keys in the snapshot file
  const keyPrefix = envKey.length > 8 ? `${envKey.slice(0, 8)}...` : 'env_key...';

  const checksum = computeSnapshotChecksum(evaluationPayload);

  const snapshot: BlackBoxSnapshot = {
    schemaVersion: '1.0.0',
    id: snapshotId,
    createdAt: now.toISOString(),
    description: options.description || (options.identity ? `Identity: ${options.identity}` : 'Environment baseline flags'),
    environment: {
      keyPrefix,
    },
    source: {
      capturedBy: 'cli',
      clientVersion: '1.0.0',
      flagsmithApiUrl: options.config.flagsmithApiUrl,
      nodeVersion: process.version,
      platform: process.platform,
    },
    evaluation: evaluationPayload,
    redactions,
    checksum,
  };

  // Validate before writing to disk
  const validation = validateSnapshot(snapshot);
  if (!validation.valid) {
    throw new Error(`Snapshot internal validation failed: ${validation.errors?.join(', ')}`);
  }

  const storage = new SnapshotStorage(options.config.storageDir);
  const { filepath } = storage.saveSnapshot(snapshot);

  return { snapshot, filepath };
}
