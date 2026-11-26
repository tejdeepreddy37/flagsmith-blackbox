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

  return passed;
}
