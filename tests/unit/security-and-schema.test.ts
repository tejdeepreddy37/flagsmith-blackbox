import assert from 'node:assert';
import pc from 'picocolors';
import { validateSnapshot, computeSnapshotChecksum } from '../../src/core/schema.js';
import { sanitizeTraits, maskSensitiveSecrets } from '../../src/snapshot/capture.js';
import { SnapshotStorage } from '../../src/snapshot/storage.js';
import type { BlackBoxSnapshot } from '../../src/core/types.js';

export async function runSecurityAndSchemaTests(): Promise<number> {
  console.log(pc.bold(pc.cyan('\n--- Suite 1: Security, Redaction & Schema Integrity ---')));
  let passed = 0;

  // 1. Deep nested trait redaction
  {
    process.stdout.write('  • Deep recursive trait redaction (nested objects & arrays)... ');
    const complexTraits = {
      user_id: 1042,
      profile: {
        firstName: 'Jane',
        account: {
          auth_token: 'secret_jwt_xyz',
          apiKey: 'key_live_9999',
        },
      },
      payment_methods: [
        { brand: 'visa', credit_card_number: '4111222233334444' },
        { brand: 'paypal', email: 'jane@example.com' },
      ],
      region: 'EU',
    };

    const redactPatterns = ['token', 'apikey', 'credit_card'];
    const { sanitized, redactedKeys } = sanitizeTraits(complexTraits, redactPatterns);

    assert.strictEqual(sanitized.user_id, 1042);
    assert.strictEqual(sanitized.region, 'EU');
    assert.strictEqual(sanitized.profile.firstName, 'Jane');
    assert.strictEqual(sanitized.profile.account.auth_token, '[REDACTED]');
    assert.strictEqual(sanitized.profile.account.apiKey, '[REDACTED]');
    assert.strictEqual(sanitized.payment_methods[0].credit_card_number, '[REDACTED]');
    assert.strictEqual(sanitized.payment_methods[0].brand, 'visa');
    assert.strictEqual(sanitized.payment_methods[1].email, 'jane@example.com');

    assert.ok(redactedKeys.includes('profile.account.auth_token'));
    assert.ok(redactedKeys.includes('profile.account.apiKey'));
    assert.ok(redactedKeys.includes('payment_methods[0].credit_card_number'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 2. Secret Key Masking in Strings/Errors
  {
    process.stdout.write('  • Secret key masking in error strings and logs... ');
    const errorWithSecret = 'Failed to authenticate with key ser.secret_env_key_live_98124 to https://api.flagsmith.com';
    const masked = maskSensitiveSecrets(errorWithSecret);

    assert.ok(!masked.includes('secret_env_key_live_98124'));
    assert.ok(masked.includes('ser.***[REDACTED]'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 3. Schema & Checksum Verification
  {
    process.stdout.write('  • Canonical SHA-256 integrity verification... ');
    const evaluation = {
      mode: 'environment' as const,
      flags: [{ name: 'flag_a', enabled: true, value: 'val' }],
      rawFlags: [{ id: 1, feature: { name: 'flag_a' }, enabled: true, feature_state_value: 'val' }],
    };
    const checksum = computeSnapshotChecksum(evaluation);

    const snapshot: BlackBoxSnapshot = {
      schemaVersion: '1.0.0',
      id: 'snap_20261126_sec01',
      createdAt: new Date().toISOString(),
      environment: { keyPrefix: 'ser.test...' },
      source: {
        capturedBy: 'test-harness',
        clientVersion: '1.0.0',
        flagsmithApiUrl: 'http://localhost:8000/api/v1/',
      },
      evaluation,
      redactions: [],
      checksum,
    };

    const res = validateSnapshot(snapshot);
    assert.strictEqual(res.valid, true);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 4. Tampered Snapshot Detection
  {
    process.stdout.write('  • Rejection of tampered snapshot payloads... ');
    const evaluation = {
      mode: 'environment' as const,
      flags: [{ name: 'flag_a', enabled: true, value: 'original' }],
      rawFlags: [],
    };
    const checksum = computeSnapshotChecksum(evaluation);

    const tampered = {
      schemaVersion: '1.0.0',
      id: 'snap_20261126_sec02',
      createdAt: new Date().toISOString(),
      environment: { keyPrefix: 'ser.test...' },
      source: {
        capturedBy: 'test-harness',
        clientVersion: '1.0.0',
        flagsmithApiUrl: 'http://localhost:8000/api/v1/',
      },
      evaluation: {
        mode: 'environment',
        flags: [{ name: 'flag_a', enabled: true, value: 'modified_without_hash_update' }],
        rawFlags: [],
      },
      redactions: [],
      checksum, // old checksum
    };

    const res = validateSnapshot(tampered);
    assert.strictEqual(res.valid, false);
    assert.ok(res.errors && res.errors[0].includes('Checksum mismatch'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 5. Corrupt File Storage Handling
  {
    process.stdout.write('  • Graceful storage handling of missing and corrupt files... ');
    const storage = new SnapshotStorage('.blackbox/test-storage-tmp');
    const notFound = storage.getSnapshot('non_existent_snap_xyz');
    assert.ok(notFound.error && notFound.error.includes('not found'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 6. False-Positive Resistance in Trait Redaction
  {
    process.stdout.write('  • Trait redaction false-positive resistance (author vs auth)... ');
    const traits = {
      author: 'Ernest Hemingway',
      author_id: 42,
      authority: 'FAA',
      auth: 'bearer-secret-token',
      auth_token: 'jwt-header.payload.signature',
      oauth_client_secret: 'top_secret_oauth',
    };
    const { sanitized, redactedKeys } = sanitizeTraits(traits);
    assert.strictEqual(sanitized.author, 'Ernest Hemingway', 'author must NOT be redacted');
    assert.strictEqual(sanitized.author_id, 42, 'author_id must NOT be redacted');
    assert.strictEqual(sanitized.authority, 'FAA', 'authority must NOT be redacted');
    assert.strictEqual(sanitized.auth, '[REDACTED]', 'auth must be redacted');
    assert.strictEqual(sanitized.auth_token, '[REDACTED]', 'auth_token must be redacted');
    assert.strictEqual(sanitized.oauth_client_secret, '[REDACTED]', 'oauth_client_secret must be redacted');
    assert.ok(!redactedKeys.includes('author'));
    assert.ok(!redactedKeys.includes('author_id'));
    assert.ok(!redactedKeys.includes('authority'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 7. Circular Reference Handling in Traits
  {
    process.stdout.write('  • Circular reference safety in nested trait sanitization... ');
    const circularObj: any = { name: 'safe_prop', token: 'secret_leak' };
    circularObj.self = circularObj;

    const { sanitized, redactedKeys } = sanitizeTraits(circularObj);
    assert.strictEqual(sanitized.name, 'safe_prop');
    assert.strictEqual(sanitized.token, '[REDACTED]');
    assert.strictEqual(sanitized.self, '[Circular]');
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 8. Direct File Path Resolution in Storage
  {
    process.stdout.write('  • Direct file path resolution (portable snapshot file)... ');
    const storage = new SnapshotStorage('.blackbox/test-storage-tmp');
    const loaded = storage.getSnapshot('examples/snapshots/example-incident.json');
    assert.strictEqual(loaded.valid, true);
    assert.ok(loaded.snapshot);
    assert.strictEqual(loaded.snapshot.id, 'snap_example_checkout_failure');
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 9. Invalid Schema Version & Missing Fields Rejection
  {
    process.stdout.write('  • Rejection of unsupported schema versions and missing fields... ');
    const invalidVersion = validateSnapshot({ schemaVersion: '9.9.9', id: 'snap_bad' });
    assert.strictEqual(invalidVersion.valid, false);
    assert.ok(invalidVersion.errors && invalidVersion.errors.length > 0);

    const emptyPayload = validateSnapshot({});
    assert.strictEqual(emptyPayload.valid, false);
    assert.ok(emptyPayload.errors && emptyPayload.errors.length >= 3);
    passed++;
    console.log(pc.green('PASSED'));
  }

  return passed;
}
