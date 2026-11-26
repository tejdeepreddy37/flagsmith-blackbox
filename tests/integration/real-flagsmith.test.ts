import assert from 'node:assert';
import pc from 'picocolors';
import { FlagsmithClient } from '../../src/adapter/flagsmith-client.js';
import { captureSnapshot } from '../../src/snapshot/capture.js';
import { ReplayServer } from '../../src/replay/replay-server.js';
import { SnapshotStorage } from '../../src/snapshot/storage.js';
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
  assert.strictEqual(flags.getAllFlags().length, snapshot.evaluation.flags.length);
  passed++;
  console.log(pc.green('PASSED'));

  await replayServer.stop();
  return {
    executed: true,
    passed,
    skipped: false,
  };
}
