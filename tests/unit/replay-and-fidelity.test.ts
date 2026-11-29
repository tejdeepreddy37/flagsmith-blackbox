import assert from 'node:assert';
import pc from 'picocolors';
import http from 'node:http';
import { ReplayServer } from '../../src/replay/replay-server.js';
import { ReplayDaemonManager } from '../../src/replay/daemon.js';
import { Flagsmith } from '@flagsmith/nodejs';
import type { BlackBoxSnapshot } from '../../src/core/types.js';

export async function runReplayAndFidelityTests(): Promise<number> {
  console.log(pc.bold(pc.cyan('\n--- Suite 2: Replay Engine, Protocol Fidelity & Daemon Safety ---')));
  let passed = 0;

  const sampleSnapshot: BlackBoxSnapshot = {
    schemaVersion: '1.0.0',
    id: 'snap_20261126_fidelity01',
    createdAt: new Date().toISOString(),
    environment: { keyPrefix: 'ser.fidelity...' },
    source: {
      capturedBy: 'test-harness',
      clientVersion: '1.0.0',
      flagsmithApiUrl: 'http://localhost:8000/api/v1/',
    },
    evaluation: {
      mode: 'identity',
      identity: {
        identifier: 'vip_user_88',
        traits: {
          tier: 'platinum',
          credits: 500,
        },
      },
      flags: [
        { name: 'dark_mode', enabled: true, value: null },
        { name: 'rate_limit', enabled: true, value: 1000 },
        { name: 'beta_features', enabled: false, value: null },
        {
          name: 'pricing_matrix',
          enabled: true,
          value: JSON.stringify({ base: 99, discount: 0.2 }),
          type: 'MULTIVARIATE',
          variant: 'variant_b',
        },
      ],
      rawFlags: [
        { id: 1, feature: { id: 1, name: 'dark_mode' }, enabled: true, feature_state_value: null },
        { id: 2, feature: { id: 2, name: 'rate_limit' }, enabled: true, feature_state_value: 1000 },
        { id: 3, feature: { id: 3, name: 'beta_features' }, enabled: false, feature_state_value: null },
        {
          id: 4,
          feature: { id: 4, name: 'pricing_matrix', type: 'MULTIVARIATE' },
          enabled: true,
          feature_state_value: JSON.stringify({ base: 99, discount: 0.2 }),
          variant: 'variant_b',
        },
      ],
    },
    redactions: [],
    checksum: 'dummy_hash_for_test',
  };

  const server = new ReplayServer({
    snapshot: sampleSnapshot,
    port: 8795,
    host: '127.0.0.1',
    silent: true,
  });

  const { url } = await server.start();

  // 1. Port conflict handling
  {
    process.stdout.write('  • Port conflict handling (throws clean EADDRINUSE error)... ');
    const conflictingServer = new ReplayServer({
      snapshot: sampleSnapshot,
      port: 8795, // Same port
      host: '127.0.0.1',
      silent: true,
    });

    let conflictCaught = false;
    try {
      await conflictingServer.start();
    } catch (err) {
      conflictCaught = true;
      assert.ok((err as Error).message.includes('already in use'));
    }
    assert.strictEqual(conflictCaught, true, 'Must catch port conflict');
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 2. Identity matching vs unknown identity
  {
    process.stdout.write('  • Identity-matching vs unknown identity isolation... ');
    const sdk = new Flagsmith({
      environmentKey: 'replay_key',
      apiUrl: url,
    });

    // Case A: Captured identity matches
    const vipFlags = await sdk.getIdentityFlags('vip_user_88');
    assert.strictEqual(vipFlags.isFeatureEnabled('dark_mode'), true);
    assert.strictEqual(vipFlags.getFeatureValue('rate_limit'), 1000);

    // Case B: Unknown identity - should NOT receive VIP user's traits
    const unknownRes = await fetch(`${url}identities/?identifier=random_stranger_99`);
    const data = (await unknownRes.json()) as any;
    assert.strictEqual(data.identifier, 'random_stranger_99');
    assert.strictEqual(unknownRes.headers.get('x-blackbox-identity-match'), 'false');
    // Unknown identity must have empty traits, NOT the VIP traits!
    assert.strictEqual(data.traits.length, 0);

    passed++;
    console.log(pc.green('PASSED'));
  }

  // 3. Multivariate and remote config types
  {
    process.stdout.write('  • Multivariate flags and complex JSON remote config evaluation... ');
    const sdk = new Flagsmith({
      environmentKey: 'replay_key',
      apiUrl: url,
    });

    const flags = await sdk.getIdentityFlags('vip_user_88');
    const pricingRaw = flags.getFeatureValue('pricing_matrix');
    assert.ok(pricingRaw);
    const pricing = JSON.parse(String(pricingRaw));
    assert.strictEqual(pricing.base, 99);
    assert.strictEqual(pricing.discount, 0.2);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 4. Unknown flag handling
  {
    process.stdout.write('  • Safe handling of non-existent/unknown flag names... ');
    const sdk = new Flagsmith({
      environmentKey: 'replay_key',
      apiUrl: url,
    });

    const flags = await sdk.getEnvironmentFlags();
    const nonExistent = flags.isFeatureEnabled('flag_that_never_existed_xyz');
    assert.strictEqual(nonExistent, false);
    const nonExistentVal = flags.getFeatureValue('flag_that_never_existed_xyz');
    assert.ok(nonExistentVal === null || nonExistentVal === undefined, 'Non-existent flag value should be null or undefined');
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 5. Malformed JSON body in POST /identities/
  {
    process.stdout.write('  • Rejection of malformed JSON payloads (HTTP 400)... ');
    const malformedRes = await fetch(`${url}identities/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'this is not valid json {{{',
    });
    assert.strictEqual(malformedRes.status, 400);
    const errBody = (await malformedRes.json()) as any;
    assert.ok(errBody.detail && errBody.detail.includes('Malformed JSON'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 6. Environment Document endpoint + real @flagsmith/nodejs local evaluation engine
  {
    process.stdout.write('  • Environment document endpoint with real @flagsmith/nodejs local evaluation... ');
    const docRes = await fetch(`${url}environment-document/`);
    assert.strictEqual(docRes.status, 200);
    const doc = (await docRes.json()) as any;
    assert.ok(doc.feature_states && doc.feature_states.length > 0);
    assert.ok(doc.project?.organisation?.id === 1);

    const localSdk = new Flagsmith({
      environmentKey: 'ser.local_replay_key',
      apiUrl: url,
      enableLocalEvaluation: true,
      environmentRefreshIntervalSeconds: 60,
    });
    const localFlags = await localSdk.getEnvironmentFlags();
    assert.strictEqual(localFlags.isFeatureEnabled('dark_mode'), true);
    assert.strictEqual(localFlags.getFeatureValue('rate_limit'), 1000);
    await localSdk.close();
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 7. Daemon safety: Verify it does NOT kill unrelated processes
  {
    process.stdout.write('  • Daemon safety: refuses to kill unrelated OS processes on PID reuse... ');
    const daemon = new ReplayDaemonManager('.blackbox/test-daemon-tmp');

    // Simulate a PID that belongs to current Node process, but port 59999 has no BlackBox server
    daemon.saveDaemon({
      pid: process.pid, // existing PID
      snapshotId: 'fake_snap',
      port: 59999, // port with no BlackBox server
      host: '127.0.0.1',
      startedAt: new Date().toISOString(),
    });

    // Calling stopDaemon must recognize port 59999 is NOT BlackBox, must clear PID file, and must NOT kill process!
    const stopResult = await daemon.stopDaemon();
    assert.strictEqual(stopResult.stopped, false);
    assert.strictEqual(daemon.getPidFile() ? true : false, true);

    passed++;
    console.log(pc.green('PASSED'));
  }

  // 8. Replay curated standalone snapshot file directly
  {
    process.stdout.write('  • Replaying curated standalone snapshot from file path... ');
    const storage = new (await import('../../src/snapshot/storage.js')).SnapshotStorage('.blackbox/snapshots');
    const snapResult = storage.getSnapshot('examples/snapshots/example-incident.json');
    assert.ok(snapResult.valid && snapResult.snapshot);

    const standaloneServer = new ReplayServer({
      snapshot: snapResult.snapshot,
      port: 8796,
      host: '127.0.0.1',
      silent: true,
    });
    const sInfo = await standaloneServer.start();

    const sdk = new Flagsmith({
      environmentKey: 'replay_key',
      apiUrl: sInfo.url,
    });
    const flags = await sdk.getIdentityFlags('eur_customer_442');
    assert.strictEqual(flags.isFeatureEnabled('checkout_v2'), true);
    assert.strictEqual(flags.isFeatureEnabled('legacy_tax_calculator'), false);
    assert.strictEqual(flags.isFeatureEnabled('dynamic_pricing'), true);

    await standaloneServer.stop();
    passed++;
    console.log(pc.green('PASSED'));
  }

  await server.stop();
  return passed;
}
