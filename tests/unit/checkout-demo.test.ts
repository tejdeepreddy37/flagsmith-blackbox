import assert from 'node:assert';
import pc from 'picocolors';
import { MockFlagsmithServer } from '../../src/adapter/mock-flagsmith.js';
import { captureSnapshot } from '../../src/snapshot/capture.js';
import { ReplayServer } from '../../src/replay/replay-server.js';
import { CheckoutService } from '../../examples/demo-app/checkout-service.js';
import { SnapshotStorage } from '../../src/snapshot/storage.js';

export async function runCheckoutDemoTests(): Promise<number> {
  console.log(pc.bold(pc.cyan('\n--- Suite 3: End-to-End Incident Lifecycle (Capture → Replay → Fix) ---')));
  let passed = 0;

  // 1. Start mock Flagsmith backend
  const mockServer = new MockFlagsmithServer({ port: 8905 });
  const mockInfo = await mockServer.start();

  process.stdout.write('  • Capturing incident snapshot from Flagsmith backend... ');
  const { snapshot } = await captureSnapshot({
    config: {
      flagsmithApiUrl: mockInfo.url,
      environmentKey: 'ser.demo_env_key',
      storageDir: '.blackbox/demo-test-snapshots',
      replayPort: 8798,
      replayHost: '127.0.0.1',
      redactTraits: ['token', 'secret'],
      strictChecksum: true,
    },
    identity: 'eur_customer_442',
    traits: {
      region: 'EU',
      tier: 'enterprise',
      secret_user_token: 'secret_jwt_xyz',
    },
    description: 'Automated Checkout Incident Test',
  });

  assert.ok(snapshot.id);
  assert.ok(snapshot.redactions.includes('secret_user_token'));
  passed++;
  console.log(pc.green('PASSED'));

  // 2. Shut down Flagsmith backend
  process.stdout.write('  • Disconnecting upstream Flagsmith backend completely... ');
  await mockServer.stop();
  passed++;
  console.log(pc.green('PASSED'));

  // 3. Start Replay Server
  process.stdout.write('  • Booting BlackBox Replay Server with frozen snapshot... ');
  const storage = new SnapshotStorage('.blackbox/demo-test-snapshots');
  const snapResult = storage.getSnapshot(snapshot.id);
  assert.ok(snapResult.snapshot);

  const replayServer = new ReplayServer({
    snapshot: snapResult.snapshot,
    port: 8798,
    host: '127.0.0.1',
    silent: true,
  });

  const replayInfo = await replayServer.start();
  passed++;
  console.log(pc.green('PASSED'));

  // 4. Deterministic Incident Reproduction
  process.stdout.write('  • Deterministically reproducing production crash on localhost... ');
  const checkout = new CheckoutService(replayInfo.url, 'replay_key');
  const items = [{ id: 'p1', name: 'Server', price: 100, quantity: 2 }];
  const user = { id: 'eur_customer_442', region: 'EU', tier: 'enterprise' };

  let crashed = false;
  let errMsg = '';
  try {
    await checkout.processCheckout(items, user, false);
  } catch (err) {
    crashed = true;
    errMsg = (err as Error).message;
  }

  assert.strictEqual(crashed, true);
  assert.ok(errMsg.includes('Missing EU VAT configuration'));
  passed++;
  console.log(pc.green('PASSED'));

  // 5. Verifying Fix against Replay Server
  process.stdout.write('  • Verifying bug resolution against replayed state... ');
  const fixedResult = await checkout.processCheckout(items, user, true); // bugFixed = true
  assert.strictEqual(fixedResult.total, 180); // $200 - $50 (25% discount) + $30 (20% VAT)
  passed++;
  console.log(pc.green('PASSED'));

  await replayServer.stop();
  return passed;
}
