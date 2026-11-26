import assert from 'node:assert';
import pc from 'picocolors';
import { validateSnapshot, computeSnapshotChecksum } from '../src/core/schema.js';
import { sanitizeTraits } from '../src/snapshot/capture.js';
import { SnapshotStorage } from '../src/snapshot/storage.js';
import { MockFlagsmithServer } from '../src/adapter/mock-flagsmith.js';
import { FlagsmithClient } from '../src/adapter/flagsmith-client.js';
import { captureSnapshot } from '../src/snapshot/capture.js';
import { ReplayServer } from '../src/replay/replay-server.js';
import { CheckoutService } from '../examples/demo-app/checkout-service.js';
import { Flagsmith } from '@flagsmith/nodejs';
import type { BlackBoxSnapshot } from '../src/core/types.js';

let totalTests = 0;
let passedTests = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  totalTests++;
  try {
    process.stdout.write(`  • ${name}... `);
    await fn();
    passedTests++;
    console.log(pc.green('PASSED'));
  } catch (err) {
    console.log(pc.red('FAILED'));
    console.error(pc.red(`    Error: ${(err as Error).message}`));
    console.error((err as Error).stack);
  }
}

async function runSuite() {
  console.log(pc.bold(pc.blue('\n🧪 RUNNING BLACKBOX AUTOMATED TEST SUITE\n')));

  // 1. Snapshot Schema & Checksum Tests
  console.log(pc.bold('1. Core Schema, Validation & Safety Rules:'));

  await test('Validates well-formed snapshot schema and SHA-256 checksum', () => {
    const evaluation = {
      mode: 'environment' as const,
      flags: [{ name: 'flag_a', enabled: true, value: 'test_val' }],
      rawFlags: [{ id: 1, feature: { name: 'flag_a' }, enabled: true, feature_state_value: 'test_val' }],
    };
    const checksum = computeSnapshotChecksum(evaluation);

    const validSnapshot: BlackBoxSnapshot = {
      schemaVersion: '1.0.0',
      id: 'snap_20261126_unit01',
      createdAt: new Date().toISOString(),
      description: 'Unit test snapshot',
      environment: { keyPrefix: 'ser.unit...' },
      source: {
        capturedBy: 'test-harness',
        clientVersion: '1.0.0',
        flagsmithApiUrl: 'http://localhost:8000/api/v1/',
      },
      evaluation,
      redactions: [],
      checksum,
    };

    const res = validateSnapshot(validSnapshot);
    assert.strictEqual(res.valid, true, 'Snapshot should be valid');
    assert.ok(res.snapshot);
  });

  await test('Detects tampered snapshot checksum', () => {
    const evaluation = {
      mode: 'environment' as const,
      flags: [{ name: 'flag_a', enabled: true, value: 'original' }],
      rawFlags: [],
    };
    const checksum = computeSnapshotChecksum(evaluation);

    // Tamper with value
    const tamperedSnapshot = {
      schemaVersion: '1.0.0',
      id: 'snap_20261126_unit02',
      createdAt: new Date().toISOString(),
      environment: { keyPrefix: 'ser.unit...' },
      source: {
        capturedBy: 'test-harness',
        clientVersion: '1.0.0',
        flagsmithApiUrl: 'http://localhost:8000/api/v1/',
      },
      evaluation: {
        mode: 'environment',
        flags: [{ name: 'flag_a', enabled: true, value: 'tampered_malicious_value' }],
        rawFlags: [],
      },
      redactions: [],
      checksum, // old checksum
    };

    const res = validateSnapshot(tamperedSnapshot);
    assert.strictEqual(res.valid, false, 'Tampered snapshot must be rejected');
    assert.ok(res.errors && res.errors[0].includes('Checksum mismatch'));
  });

  await test('Accurately redacts sensitive trait keys', () => {
    const traits = {
      email: 'user@example.com',
      authToken: 'secret_jwt_token',
      passwordHash: 'argon2id$secret',
      credit_card_last4: '4242',
      region: 'EU',
      tier: 'pro',
    };

    const redactPatterns = ['token', 'password', 'credit_card'];
    const { sanitized, redactedKeys } = sanitizeTraits(traits, redactPatterns);

    assert.strictEqual(sanitized.email, 'user@example.com');
    assert.strictEqual(sanitized.region, 'EU');
    assert.strictEqual(sanitized.tier, 'pro');
    assert.strictEqual(sanitized.authToken, '[REDACTED]');
    assert.strictEqual(sanitized.passwordHash, '[REDACTED]');
    assert.strictEqual(sanitized.credit_card_last4, '[REDACTED]');
    assert.deepStrictEqual(redactedKeys.sort(), ['authToken', 'credit_card_last4', 'passwordHash'].sort());
  });

  // 2. Integration with Flagsmith & Replay Protocol
  console.log(pc.bold('\n2. Flagsmith Protocol, Capture & Deterministic Replay:'));

  const mockServer = new MockFlagsmithServer({ port: 8901 });
  let mockInfo: { port: number; host: string; url: string };

  await test('Starts mock Flagsmith backend and fetches environment flags', async () => {
    mockInfo = await mockServer.start();
    const client = new FlagsmithClient({
      apiUrl: mockInfo.url,
      environmentKey: 'ser.test_key',
    });

    const health = await client.checkHealth();
    assert.strictEqual(health.reachable, true);

    const envFlags = await client.getEnvironmentFlags();
    assert.ok(envFlags.flags.length >= 4);
    assert.strictEqual(envFlags.flags.find((f) => f.name === 'checkout_v2')?.enabled, true);
  });

  let capturedSnapId = '';
  await test('Captures real identity evaluation snapshot to disk', async () => {
    const { snapshot, filepath } = await captureSnapshot({
      config: {
        flagsmithApiUrl: mockInfo.url,
        environmentKey: 'ser.test_key',
        storageDir: '.blackbox/test-snapshots',
        replayPort: 8790,
        replayHost: '127.0.0.1',
        redactTraits: ['password', 'secret', 'token'],
        strictChecksum: true,
      },
      identity: 'eur_customer_442',
      traits: {
        region: 'EU',
        tier: 'enterprise',
        userSecret: 'super_secret_value',
      },
      description: 'Automated test snapshot',
    });

    assert.ok(snapshot.id.startsWith('snap_'));
    assert.strictEqual(snapshot.evaluation.mode, 'identity');
    assert.strictEqual(snapshot.evaluation.identity?.identifier, 'eur_customer_442');
    assert.strictEqual(snapshot.evaluation.identity?.traits.userSecret, '[REDACTED]');
    assert.ok(snapshot.redactions.includes('userSecret'));

    capturedSnapId = snapshot.id;
  });

  await test('Shuts down Flagsmith backend to prove offline independence', async () => {
    await mockServer.stop();
    const client = new FlagsmithClient({
      apiUrl: mockInfo.url,
      environmentKey: 'ser.test_key',
      timeoutMs: 500,
    });
    const health = await client.checkHealth();
    assert.strictEqual(health.reachable, false, 'Flagsmith backend must be unreachable');
  });

  let replayServer: ReplayServer;
  let replayUrl = '';

  await test('Starts BlackBox Replay Server serving captured snapshot', async () => {
    const storage = new SnapshotStorage('.blackbox/test-snapshots');
    const res = storage.getSnapshot(capturedSnapId);
    assert.ok(res.snapshot, 'Snapshot must be loaded from storage');

    replayServer = new ReplayServer({
      snapshot: res.snapshot,
      port: 8790,
      host: '127.0.0.1',
      silent: true,
    });

    const info = await replayServer.start();
    replayUrl = info.url;
    assert.strictEqual(replayUrl, 'http://127.0.0.1:8790/api/v1/');
  });

  await test('Official @flagsmith/nodejs SDK evaluates replayed flags identically', async () => {
    const sdk = new Flagsmith({
      environmentKey: 'dummy_replay_key',
      apiUrl: replayUrl,
    });

    // Evaluate replayed identity
    const flags = await sdk.getIdentityFlags('eur_customer_442');

    assert.strictEqual(flags.isFeatureEnabled('dynamic_pricing'), true);
    assert.strictEqual(flags.isFeatureEnabled('checkout_v2'), true);
    assert.strictEqual(flags.isFeatureEnabled('legacy_tax_calculator'), false);

    const tierDiscount = flags.getFeatureValue('tier_discount');
    assert.ok(tierDiscount);
    const parsedDiscount = JSON.parse(String(tierDiscount));
    assert.strictEqual(parsedDiscount.enterprise, 0.25);
  });

  // 3. Application Incident Reproduction Test
  console.log(pc.bold('\n3. Real-World Application Incident Reproduction:'));

  await test('Reproduces production checkout crash deterministically on localhost', async () => {
    const checkout = new CheckoutService(replayUrl, 'dummy_replay_key');
    const items = [{ id: 'p1', name: 'Cloud Server', price: 100, quantity: 2 }];
    const user = { id: 'eur_customer_442', region: 'EU', tier: 'enterprise' };

    let crashed = false;
    let errorMessage = '';

    try {
      await checkout.processCheckout(items, user, false);
    } catch (err) {
      crashed = true;
      errorMessage = (err as Error).message;
    }

    assert.strictEqual(crashed, true, 'Checkout must crash because legacy tax is OFF and EU VAT is missing');
    assert.ok(
      errorMessage.includes('Missing EU VAT configuration'),
      `Unexpected error message: ${errorMessage}`
    );
  });

  await test('Verifies checkout succeeds once fallback fix is applied', async () => {
    const checkout = new CheckoutService(replayUrl, 'dummy_replay_key');
    const items = [{ id: 'p1', name: 'Cloud Server', price: 100, quantity: 2 }];
    const user = { id: 'eur_customer_442', region: 'EU', tier: 'enterprise' };

    const result = await checkout.processCheckout(items, user, true); // bugFixed = true

    assert.strictEqual(result.subtotal, 200);
    assert.strictEqual(result.discount, 50); // 25% enterprise discount
    assert.strictEqual(result.tax, 30); // 20% EU VAT on (200 - 50)
    assert.strictEqual(result.total, 180);
    assert.strictEqual(result.appliedFlags.checkout_v2, true);
    assert.strictEqual(result.appliedFlags.legacy_tax_calculator, false);
  });

  await test('Stops BlackBox Replay Server cleanly', async () => {
    await replayServer.stop();
    const status = replayServer.getStatus();
    assert.strictEqual(status.running, false);
  });

  // Summary
  console.log(pc.bold(pc.blue('\n======================================================')));
  if (passedTests === totalTests) {
    console.log(pc.bold(pc.green(`✔ ALL ${totalTests} TESTS PASSED WITH 100% SUCCESS RATE!`)));
  } else {
    console.log(pc.bold(pc.red(`✖ ${totalTests - passedTests} OF ${totalTests} TESTS FAILED!`)));
    process.exit(1);
  }
  console.log(pc.bold(pc.blue('======================================================\n')));
}

runSuite().catch((err) => {
  console.error(pc.red(`Fatal test suite error: ${err.message}`));
  process.exit(1);
});
