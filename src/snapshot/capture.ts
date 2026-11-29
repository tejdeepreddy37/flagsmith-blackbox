import { randomBytes } from 'node:crypto';
import { FlagsmithClient } from '../adapter/flagsmith-client.js';
import { SnapshotStorage } from './storage.js';
import { computeSnapshotChecksum, validateSnapshot } from '../core/schema.js';
import { BLACKBOX_VERSION } from '../core/version.js';
import type { BlackBoxConfig, BlackBoxSnapshot, BlackBoxEvaluationPayload } from '../core/types.js';

export interface CaptureOptions {
  config: BlackBoxConfig;
  environmentKey?: string;
  identity?: string;
  traits?: Record<string, any>;
  description?: string;
  readOnly?: boolean;
}

/**
 * Masks sensitive API keys and bearer tokens from strings, logs, or error messages.
 */
export function maskSensitiveSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(/ser\.[a-zA-Z0-9_-]{6,}/g, 'ser.***[REDACTED]')
    .replace(/(Bearer\s+)[a-zA-Z0-9._\-+/=]{6,}/gi, '$1***[REDACTED]');
}

/**
 * Checks if a key name matches any sensitive redaction pattern.
 * Avoids false positives (e.g., 'author', 'authority' do not match 'auth').
 */
export function isKeySensitive(
  key: string,
  redactPatterns: string[] = ['password', 'token', 'secret', 'ssn', 'credit_card', 'auth', 'api_key', 'apikey']
): boolean {
  if (!redactPatterns || !Array.isArray(redactPatterns)) return false;
  const lower = key.toLowerCase();

  for (const pattern of redactPatterns) {
    const plower = pattern.toLowerCase();

    // Special handling for short word 'auth' to avoid matching 'author' or 'authority'
    if (plower === 'auth') {
      if (
        lower === 'auth' ||
        lower === 'authorization' ||
        /^(oauth|auth)($|[_\-A-Z0-9])/.test(key) ||
        /(_|-)(oauth|auth)($|[_\-A-Z0-9])/.test(key)
      ) {
        return true;
      }
      continue;
    }

    if (lower.includes(plower)) {
      return true;
    }
  }

  return false;
}

/**
 * Recursively sanitizes traits and redacts sensitive keys at any object depth.
 * Tracks full dotted paths for auditability (e.g., 'user.credentials.api_key').
 * Protected against circular references via WeakSet.
 */
export function sanitizeTraits(
  traits: Record<string, any>,
  redactPatterns: string[] = ['password', 'token', 'secret', 'ssn', 'credit_card', 'auth', 'api_key', 'apikey'],
  parentPath: string = '',
  seen: WeakSet<object> = new WeakSet()
): { sanitized: Record<string, any>; redactedKeys: string[] } {
  const sanitized: Record<string, any> = {};
  const redactedKeys: string[] = [];

  if (!traits || typeof traits !== 'object') {
    return { sanitized: {}, redactedKeys: [] };
  }

  if (seen.has(traits)) {
    return { sanitized: '[Circular]' as any, redactedKeys: [] };
  }
  seen.add(traits);

  for (const [key, val] of Object.entries(traits)) {
    const currentPath = parentPath ? `${parentPath}.${key}` : key;
    const isSensitive = isKeySensitive(key, redactPatterns);

    if (isSensitive) {
      sanitized[key] = '[REDACTED]';
      redactedKeys.push(currentPath);
    } else if (val !== null && typeof val === 'object') {
      if (Array.isArray(val)) {
        // Redact inside array elements
        const sanitizedArray: any[] = [];
        val.forEach((item, index) => {
          if (item !== null && typeof item === 'object') {
            const nested = sanitizeTraits(item, redactPatterns, `${currentPath}[${index}]`, seen);
            sanitizedArray.push(nested.sanitized);
            redactedKeys.push(...nested.redactedKeys);
          } else {
            sanitizedArray.push(item);
          }
        });
        sanitized[key] = sanitizedArray;
      } else {
        // Redact nested object
        const nested = sanitizeTraits(val, redactPatterns, currentPath, seen);
        sanitized[key] = nested.sanitized;
        redactedKeys.push(...nested.redactedKeys);
      }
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
  const rawKey = options.environmentKey || options.config.environmentKey;
  if (!rawKey || !rawKey.trim()) {
    throw new Error(
      'Environment key is required to capture from Flagsmith. Provide --key or set FLAGSMITH_ENVIRONMENT_KEY.'
    );
  }
  const envKey = rawKey.trim();

  const client = new FlagsmithClient({
    apiUrl: options.config.flagsmithApiUrl,
    environmentKey: envKey,
  });

  const startTime = Date.now();
  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10).replace(/-/g, '');
  const randSuffix = randomBytes(3).toString('hex');
  const snapshotId = `snap_${dateStr}_${randSuffix}`;

  let evaluationPayload: BlackBoxEvaluationPayload;
  const redactions: string[] = [];

  try {
    if (options.identity) {
      // Automatically use non-mutating read-only GET when explicitly requested OR when no traits are provided
      const hasTraits = options.traits && Object.keys(options.traits).length > 0;
      const useReadOnly = Boolean(options.readOnly) || !hasTraits;

      if (useReadOnly) {
        // Safe non-mutating capture of existing identity and traits from Flagsmith
        const result = await client.getIdentityFlags(options.identity, hasTraits ? options.traits : undefined, true);
        const { sanitized, redactedKeys } = sanitizeTraits(result.identity?.traits || {}, options.config.redactTraits);
        redactions.push(...redactedKeys);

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
        const rawTraits = options.traits || {};

        // Capture from Flagsmith identities endpoint (POST /identities/ when traits are provided)
        const result = await client.getIdentityFlags(options.identity, rawTraits, false);

        // Merge any existing server-side traits returned by Flagsmith with provided traits before redaction
        const mergedTraits = { ...(result.identity?.traits || {}), ...rawTraits };
        const { sanitized, redactedKeys } = sanitizeTraits(mergedTraits, options.config.redactTraits);
        redactions.push(...redactedKeys);

        evaluationPayload = {
          mode: 'identity',
          identity: {
            identifier: options.identity,
            traits: sanitized,
          },
          flags: result.flags,
          rawFlags: result.rawFlags,
        };
      }
    } else {
      // Environment-level Flags Capture
      const result = await client.getEnvironmentFlags();

      evaluationPayload = {
        mode: 'environment',
        flags: result.flags,
        rawFlags: result.rawFlags,
      };
    }
  } catch (err) {
    // Sanitize any API key that may have been mirrored in the error message
    const cleanError = maskSensitiveSecrets((err as Error).message);
    throw new Error(cleanError);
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
      clientVersion: BLACKBOX_VERSION,
      flagsmithApiUrl: options.config.flagsmithApiUrl,
      nodeVersion: process.version,
      platform: process.platform,
      captureDurationMs: Date.now() - startTime,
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
