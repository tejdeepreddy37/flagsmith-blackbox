import assert from 'node:assert';
import pc from 'picocolors';
import { runRegressionTest } from '../../src/runner/test-runner.js';
import type { BlackBoxSnapshot } from '../../src/core/types.js';

export async function runRegressionRunnerTests(): Promise<number> {
  console.log(pc.bold(pc.cyan('\n--- Suite 6: Automated Regression Runner & Ephemeral Replay ---')));
  let passed = 0;

  const testSnapshot: BlackBoxSnapshot = {
    schemaVersion: '1.0.0',
    id: 'snap_runner_test_01',
    createdAt: new Date().toISOString(),
    environment: { keyPrefix: 'ser.runner...' },
    source: {
      capturedBy: 'test-harness',
      clientVersion: '1.0.0',
      flagsmithApiUrl: 'http://localhost:8000/api/v1/',
    },
    evaluation: {
      mode: 'identity',
      identity: {
        identifier: 'test_client_user',
        traits: { plan: 'enterprise' },
      },
      flags: [
        { name: 'beta_access', enabled: true, value: null },
      ],
      rawFlags: [],
    },
    redactions: [],
    checksum: 'chk_dummy_runner',
  };

  // 1. Successful regression test execution
  {
    process.stdout.write('  • Executing successful test command with injected FLAGSMITH_API_URL... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command: 'node -e "if (!process.env.FLAGSMITH_API_URL) process.exit(1); process.exit(0);"',
      silent: true,
    });

    assert.strictEqual(result.passed, true);
    assert.strictEqual(result.exitCode, 0);
    assert.ok(result.replayUrl.includes('http://127.0.0.1:'));
    assert.ok(result.durationMs >= 0);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 2. Failing regression test detection
  {
    process.stdout.write('  • Detecting failing regression test command and reporting exit code... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command: 'node -e "process.exit(42);"',
      silent: true,
    });

    assert.strictEqual(result.passed, false);
    assert.strictEqual(result.exitCode, 42);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 3. Ephemeral server cleanup
  {
    process.stdout.write('  • Verifying ephemeral replay server port is cleanly freed after test... ');
    const ephemeralPort = 8844;
    await runRegressionTest({
      snapshot: testSnapshot,
      command: 'node -e "process.exit(0);"',
      port: ephemeralPort,
      silent: true,
    });

    // Attempt to connect immediately to verify port is closed
    let connectionRefused = false;
    try {
      await fetch(`http://127.0.0.1:${ephemeralPort}/health`, { signal: AbortSignal.timeout(500) });
    } catch {
      connectionRefused = true;
    }

    assert.strictEqual(connectionRefused, true, 'Port must be closed after runRegressionTest');
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 4. Strict mode rejects test that never hits ReplayServer
  {
    process.stdout.write('  • Strict mode fails if command exits 0 without querying ReplayServer... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command: 'node -e "process.exit(0);"',
      silent: true,
      requireReplayHits: true,
    });

    assert.strictEqual(result.passed, false);
    assert.ok(result.failureReason && result.failureReason.includes('0'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 5. Timeout terminates hanging command and cleans up port
  {
    process.stdout.write('  • Regression runner enforces timeout and cleans up ephemeral port... ');
    const timeoutPort = 8845;
    let timedOut = false;
    try {
      await runRegressionTest({
        snapshot: testSnapshot,
        command: 'node -e "setTimeout(() => {}, 10000);"',
        port: timeoutPort,
        timeoutMs: 250,
        silent: true,
      });
    } catch (err) {
      timedOut = true;
      assert.ok((err as Error).message.includes('timed out'));
    }
    assert.strictEqual(timedOut, true);

    let connectionRefused = false;
    try {
      await fetch(`http://127.0.0.1:${timeoutPort}/health`, { signal: AbortSignal.timeout(500) });
    } catch {
      connectionRefused = true;
    }
    assert.strictEqual(connectionRefused, true, 'Port must be closed after timeout');
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 6. Strict mode rejects drifted identity queries (0 matched replay hits)
  {
    process.stdout.write('  • Strict mode rejects test querying wrong identity (0 matched hits)... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command:
        'node --input-type=module -e "await fetch(process.env.FLAGSMITH_API_URL + \'identities/?identifier=wrong_user_xyz\');"',
      silent: true,
      requireReplayHits: true,
    });

    assert.strictEqual(result.passed, false);
    assert.strictEqual(result.auditSummary.totalRequests, 1);
    assert.strictEqual(result.auditSummary.matchedRequests, 0);
    assert.strictEqual(result.auditSummary.driftedRequests, 1);
    assert.ok(result.failureReason && result.failureReason.includes('drift'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 7. Case C: Strict mode fails on mixed 1 matched hit + 1 drifted miss
  {
    process.stdout.write('  • Case C: Strict mode fails when 1 hit is mixed with 1 drifted miss... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command:
        'node --input-type=module -e "await fetch(process.env.FLAGSMITH_API_URL + \'identities/?identifier=test_client_user\'); await fetch(process.env.FLAGSMITH_API_URL + \'identities/?identifier=wrong_user\');"',
      silent: true,
      requireReplayHits: true,
    });

    assert.strictEqual(result.passed, false);
    assert.strictEqual(result.auditSummary.matchedRequests, 1);
    assert.strictEqual(result.auditSummary.driftedRequests, 1);
    assert.ok(result.failureReason && result.failureReason.includes('Context drift'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 8. Case F: Strict mode catches silent SDK defaultFlagHandler fallback on wrong URL
  {
    process.stdout.write('  • Case F: Strict mode catches silent SDK defaultFlagHandler fallback on wrong URL... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command:
        'node --input-type=module -e "import { Flagsmith, DefaultFlag } from \'@flagsmith/nodejs\'; const c = new Flagsmith({ environmentKey: \'replay\', apiUrl: \'http://127.0.0.1:59998/api/v1/\', requestTimeoutSeconds: 1, defaultFlagHandler: (k) => new DefaultFlag(k, true, null) }); const f = await c.getIdentityFlags(\'test_client_user\'); if (!f.isFeatureEnabled(\'beta_access\')) process.exit(1);"',
      silent: true,
      requireReplayHits: true,
    });

    assert.strictEqual(result.passed, false, 'Strict mode must fail when SDK uses fallback defaults instead of hitting ReplayServer');
    assert.strictEqual(result.auditSummary.totalRequests, 0);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 9. Case K: Unexpected 404 endpoint hit recorded as drift & rejected in strict mode
  {
    process.stdout.write('  • Case K: Unexpected 404 endpoint recorded as drift and fails strict mode... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command:
        'node --input-type=module -e "await fetch(process.env.FLAGSMITH_API_URL + \'identities/?identifier=test_client_user\'); await fetch(process.env.FLAGSMITH_API_URL + \'unknown-route/\');"',
      silent: true,
      requireReplayHits: true,
    });

    assert.strictEqual(result.passed, false);
    assert.strictEqual(result.auditSummary.matchedRequests, 1);
    assert.strictEqual(result.auditSummary.driftedRequests, 1);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 10. Empty command string validation
  {
    process.stdout.write('  • Rejection of empty or whitespace test commands... ');
    let emptyCaught = false;
    try {
      await runRegressionTest({
        snapshot: testSnapshot,
        command: '   ',
        silent: true,
      });
    } catch (err) {
      emptyCaught = true;
      assert.ok((err as Error).message.includes('command string cannot be empty'));
    }
    assert.strictEqual(emptyCaught, true, 'Must reject empty command strings');
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 11. Malformed JSON body in POST /identities/ recorded as drift and fails strict mode
  {
    process.stdout.write('  • Malformed JSON request body recorded as drift and fails strict mode... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command:
        'node --input-type=module -e "await fetch(process.env.FLAGSMITH_API_URL + \'identities/\', { method: \'POST\', body: \'not valid json {\' });"',
      silent: true,
      requireReplayHits: true,
    });

    assert.strictEqual(result.passed, false);
    assert.strictEqual(result.auditSummary.totalRequests, 1);
    assert.strictEqual(result.auditSummary.matchedRequests, 0);
    assert.strictEqual(result.auditSummary.driftedRequests, 1);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 12. Failure reason populated when command exits non-zero
  {
    process.stdout.write('  • Populating descriptive failureReason on non-zero exit codes... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command: 'node -e "process.exit(7);"',
      silent: true,
    });

    assert.strictEqual(result.passed, false);
    assert.strictEqual(result.exitCode, 7);
    assert.ok(result.failureReason && result.failureReason.includes('exit code 7'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 13. Dynamic injection of BLACKBOX_IDENTITY into child process environment
  {
    process.stdout.write('  • Injected BLACKBOX_IDENTITY matches snapshot target user... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command: 'node -e "if (process.env.BLACKBOX_IDENTITY !== \'test_client_user\') process.exit(1);"',
      silent: true,
    });

    assert.strictEqual(result.passed, true);
    assert.strictEqual(result.exitCode, 0);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 14. Flagsmith SDK analytics absorption (POST /api/v1/analytics/flags/) alongside functional evaluation
  {
    process.stdout.write('  • Flagsmith SDK analytics absorption alongside functional evaluation... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command:
        'node --input-type=module -e "await fetch(process.env.FLAGSMITH_API_URL + \'identities/?identifier=test_client_user\'); await fetch(process.env.FLAGSMITH_API_URL + \'analytics/flags/\', { method: \'POST\', body: JSON.stringify({ beta_access: 1 }) });"',
      silent: true,
      requireReplayHits: true,
    });

    assert.strictEqual(result.passed, true, 'Analytics telemetry pings must not fail strict regression tests');
    assert.strictEqual(result.auditSummary.totalRequests, 2);
    assert.strictEqual(result.auditSummary.functionalRequests, 1);
    assert.strictEqual(result.auditSummary.matchedFunctionalRequests, 1);
    assert.strictEqual(result.auditSummary.analyticsRequests, 1);
    assert.strictEqual(result.auditSummary.driftedRequests, 0);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 15. Adversarial: Analytics-only request strictly fails regression verification (zero false-passes on telemetry)
  {
    process.stdout.write('  • Adversarial: Analytics-only request strictly rejected in strict mode... ');
    const result = await runRegressionTest({
      snapshot: testSnapshot,
      command:
        'node --input-type=module -e "await fetch(process.env.FLAGSMITH_API_URL + \'analytics/flags/\', { method: \'POST\', body: JSON.stringify({ beta_access: 1 }) });"',
      silent: true,
      requireReplayHits: true,
    });

    assert.strictEqual(result.passed, false, 'Analytics-only traffic must NOT pass strict regression verification');
    assert.strictEqual(result.auditSummary.totalRequests, 1);
    assert.strictEqual(result.auditSummary.functionalRequests, 0);
    assert.strictEqual(result.auditSummary.analyticsRequests, 1);
    assert.strictEqual(result.auditSummary.matchedFunctionalRequests, 0);
    assert.ok(result.failureReason && result.failureReason.includes('telemetry/analytics'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 16. Authoritative version synchronization check
  {
    process.stdout.write('  • Authoritative version synchronization (BLACKBOX_VERSION vs package.json)... ');
    const { BLACKBOX_VERSION } = await import('../../src/core/version.js');
    const { readFileSync } = await import('node:fs');
    const pkg = JSON.parse(readFileSync('package.json', 'utf-8'));
    assert.strictEqual(BLACKBOX_VERSION, pkg.version, 'BLACKBOX_VERSION must match package.json version');
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 17. Adversarial: Environment document download alone strictly rejected in strict mode
  {
    process.stdout.write('  • Adversarial: Environment document download alone rejected in strict mode... ');
    const envSnapshot: BlackBoxSnapshot = {
      ...testSnapshot,
      id: 'snap_env_test_01',
      evaluation: {
        mode: 'environment',
        flags: [{ name: 'feature_a', enabled: true, value: null }],
        rawFlags: [],
      },
    };

    const result = await runRegressionTest({
      snapshot: envSnapshot,
      command:
        'node --input-type=module -e "await fetch(process.env.FLAGSMITH_API_URL + \'environment-document/\');"',
      silent: true,
      requireReplayHits: true,
    });

    assert.strictEqual(result.passed, false, 'Fetching environment document alone must NOT pass strict regression verification');
    assert.strictEqual(result.auditSummary.totalRequests, 1);
    assert.strictEqual(result.auditSummary.functionalRequests, 0);
    assert.strictEqual(result.auditSummary.documentRequests, 1);
    assert.ok(result.failureReason && result.failureReason.includes('environment document'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  return passed;
}
