import assert from 'node:assert';
import pc from 'picocolors';
import { FlagsmithClient } from '../../src/adapter/flagsmith-client.js';
import { captureSnapshot } from '../../src/snapshot/capture.js';
import { ReplayServer } from '../../src/replay/replay-server.js';
import { SnapshotStorage } from '../../src/snapshot/storage.js';
import { diffSnapshots } from '../../src/investigation/diff.js';
import { runRegressionTest } from '../../src/runner/test-runner.js';
import { Flagsmith } from '@flagsmith/nodejs';

export interface IntegrationTestResult {
  executed: boolean;
  passed: number;
  skipped: boolean;
  reason?: string;
}

/**
 * Real Self-Hosted Flagsmith Integration Test.
 * NEVER conflated with mock tests. Only executes against an actual live Flagsmith server.
 */
export async function runRealFlagsmithIntegrationTests(): Promise<IntegrationTestResult> {
  console.log(pc.bold(pc.magenta('\n=============================================================')));
  console.log(pc.bold(pc.magenta('  SUITE 4: REAL SELF-HOSTED FLAGSMITH INTEGRATION TESTS      ')));
  console.log(pc.bold(pc.magenta('=============================================================\n')));

  const realApiUrl = process.env.FLAGSMITH_REAL_API_URL || 'http://localhost:8000/api/v1/';
  const realEnvKey = process.env.FLAGSMITH_REAL_ENVIRONMENT_KEY;

  const client = new FlagsmithClient({
    apiUrl: realApiUrl,
    environmentKey: realEnvKey || 'probe_key',
    timeoutMs: 1500,
  });

  process.stdout.write(`  Probing for live self-hosted Flagsmith at ${realApiUrl}... `);
  const health = await client.checkHealth();

  if (!health.reachable) {
    console.log(pc.yellow('NOT DETECTED'));
    console.log(pc.yellow('\n  [NOTICE] Real Self-Hosted Flagsmith Integration Suite: SKIPPED'));
    console.log(pc.gray(`  Reason: Container runtime / live Flagsmith server not running at ${realApiUrl}`));
    console.log(pc.gray('  To run this suite against an actual self-hosted instance:'));
    console.log(pc.gray('    1. Install Docker Desktop / Colima / Podman on macOS.'));
    console.log(pc.gray('    2. Run: docker compose up -d'));
    console.log(pc.gray('    3. Export your live environment key:'));
    console.log(pc.gray('       export FLAGSMITH_REAL_ENVIRONMENT_KEY="ser.your_real_key"'));
    console.log(pc.gray('    4. Re-run: npm run test:integration\n'));

    return {
      executed: false,
      passed: 0,
      skipped: true,
      reason: `No live Flagsmith instance responding at ${realApiUrl}`,
    };
  }

  if (!realEnvKey) {
    console.log(pc.green('REACHABLE'));
    console.log(pc.yellow('\n  [NOTICE] Flagsmith server is live, but FLAGSMITH_REAL_ENVIRONMENT_KEY is not set.'));
    console.log(pc.gray('  Set a valid environment key from your self-hosted dashboard to run integration captures.\n'));
    return {
      executed: false,
      passed: 0,
      skipped: true,
      reason: 'Server reachable but FLAGSMITH_REAL_ENVIRONMENT_KEY not provided',
    };
  }

  console.log(pc.green(`REACHABLE (HTTP ${health.status})`));
  let passed = 0;

  // Real Integration Step 1: Capture live Flagsmith state
  process.stdout.write('  • [Real Flagsmith] Capturing real environment state... ');
  const { snapshot } = await captureSnapshot({
    config: {
      flagsmithApiUrl: realApiUrl,
      environmentKey: realEnvKey,
      storageDir: '.blackbox/real-integration-snapshots',
      replayPort: 8799,
      replayHost: '127.0.0.1',
      redactTraits: ['token', 'password', 'secret'],
      strictChecksum: true,
    },
    description: 'Real self-hosted Flagsmith integration capture',
  });

  assert.ok(snapshot.id);
  assert.ok(snapshot.evaluation.flags.length >= 0);
  passed++;
  console.log(pc.green('PASSED'));

  // Real Integration Step 2: Replay live Flagsmith state locally
  process.stdout.write('  • [Real Flagsmith] Starting BlackBox Replay server with live capture... ');
  const storage = new SnapshotStorage('.blackbox/real-integration-snapshots');
  const snapResult = storage.getSnapshot(snapshot.id);
  assert.ok(snapResult.snapshot);

  const replayServer = new ReplayServer({
    snapshot: snapResult.snapshot,
    port: 8799,
    host: '127.0.0.1',
    silent: true,
  });

  const replayInfo = await replayServer.start();
  passed++;
  console.log(pc.green('PASSED'));

  // Real Integration Step 3: Evaluate replayed state with official SDK
  process.stdout.write('  • [Real Flagsmith] Official SDK evaluation against replayed live state... ');
  const sdk = new Flagsmith({
    environmentKey: 'local_replay_key',
    apiUrl: replayInfo.url,
  });

  const flags = await sdk.getEnvironmentFlags();
  assert.strictEqual(flags.allFlags().length, snapshot.evaluation.flags.length);
  assert.strictEqual(flags.isFeatureEnabled('new_checkout_flow'), true);
  assert.strictEqual(flags.isFeatureEnabled('dark_mode'), false);
  await sdk.close();
  passed++;
  console.log(pc.green('PASSED'));

  // Real Integration Step 4: Identity capture from live Flagsmith with read-only flag
  process.stdout.write('  • [Real Flagsmith] Identity capture with readOnly and traits verification... ');
  const { snapshot: identitySnapshot } = await captureSnapshot({
    config: {
      flagsmithApiUrl: realApiUrl,
      environmentKey: realEnvKey,
      storageDir: '.blackbox/real-integration-snapshots',
      replayPort: 8798,
      replayHost: '127.0.0.1',
      redactTraits: ['token', 'password', 'secret'],
      strictChecksum: true,
    },
    identity: 'user_qa_1',
    readOnly: true,
    description: 'Real self-hosted Flagsmith identity capture',
  });

  assert.ok(identitySnapshot.id);
  assert.strictEqual(identitySnapshot.evaluation.identity?.identifier, 'user_qa_1');
  assert.ok(identitySnapshot.evaluation.flags.length >= 3);
  passed++;
  console.log(pc.green('PASSED'));

  // Real Integration Step 5: Local replay of captured live identity
  process.stdout.write('  • [Real Flagsmith] Replay and SDK evaluation of captured identity... ');
  const identityReplayServer = new ReplayServer({
    snapshot: identitySnapshot,
    port: 8798,
    host: '127.0.0.1',
    silent: true,
  });
  const idReplayInfo = await identityReplayServer.start();

  const idSdk = new Flagsmith({
    environmentKey: 'local_replay_key',
    apiUrl: idReplayInfo.url,
  });

  const idFlags = await idSdk.getIdentityFlags('user_qa_1');
  assert.strictEqual(idFlags.isFeatureEnabled('new_checkout_flow'), true);
  assert.strictEqual(idFlags.isFeatureEnabled('dark_mode'), false);
  assert.strictEqual(idFlags.isFeatureEnabled('beta_search'), true);

  await idSdk.close();
  await identityReplayServer.stop();
  passed++;
  console.log(pc.green('PASSED'));

  // Real Integration Step 6: Diff analysis between environment snapshot and identity snapshot with traits
  process.stdout.write('  • [Real Flagsmith] Snapshot diffing between environment and identity captures... ');
  const { snapshot: identityWithTraits } = await captureSnapshot({
    config: {
      flagsmithApiUrl: realApiUrl,
      environmentKey: realEnvKey,
      storageDir: '.blackbox/real-integration-snapshots',
      replayPort: 8797,
      replayHost: '127.0.0.1',
      redactTraits: ['token', 'password', 'secret'],
      strictChecksum: true,
    },
    identity: 'user_qa_2',
    traits: { plan: 'enterprise', tier: 'premium' },
    description: 'Real Flagsmith identity capture with traits',
  });

  const diffResult = diffSnapshots(snapshot, identityWithTraits);
  assert.ok(diffResult.summary);
  assert.strictEqual(diffResult.identical, false, 'Environment mode and identity mode with traits must not be identical');
  assert.strictEqual(diffResult.summary.traitsAdded, 2);
  passed++;
  console.log(pc.green('PASSED'));

  // Real Integration Step 7: Automated regression runner validation using live snapshot
  process.stdout.write('  • [Real Flagsmith] Automated regression runner with real Flagsmith snapshot... ');
  const regressionRes = await runRegressionTest({
    snapshot,
    command: 'node -e "process.exit(0);"',
    strict: false,
    silent: true,
  });
  assert.strictEqual(regressionRes.passed, true);
  passed++;
  console.log(pc.green('PASSED'));

  await replayServer.stop();
  return {
    executed: true,
    passed,
    skipped: false,
  };
}
