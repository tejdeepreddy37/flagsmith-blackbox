import assert from 'node:assert';
import pc from 'picocolors';
import { diffSnapshots, formatDiffMarkdown } from '../../src/investigation/diff.js';
import { ReplayServer } from '../../src/replay/replay-server.js';
import { FlagsmithClient } from '../../src/adapter/flagsmith-client.js';
import { MockFlagsmithServer } from '../../src/adapter/mock-flagsmith.js';
import type { BlackBoxSnapshot } from '../../src/core/types.js';

export async function runDiffAndDriftTests(): Promise<number> {
  console.log(pc.bold(pc.cyan('\n--- Suite 5: Snapshot Diffing, Context Drift & Read-Only Safety ---')));
  let passed = 0;

  const baseSnapshot: BlackBoxSnapshot = {
    schemaVersion: '1.0.0',
    id: 'snap_base_01',
    createdAt: new Date().toISOString(),
    environment: { keyPrefix: 'ser.base...' },
    source: {
      capturedBy: 'cli',
      clientVersion: '1.0.0',
      flagsmithApiUrl: 'http://localhost:8000/api/v1/',
    },
    evaluation: {
      mode: 'identity',
      identity: {
        identifier: 'user_baseline',
        traits: { region: 'US', tier: 'standard' },
      },
      flags: [
        { name: 'checkout_v2', enabled: false, value: null },
        { name: 'legacy_tax_calculator', enabled: true, value: null },
        { name: 'discount_rate', enabled: true, value: 0.1, type: 'MULTIVARIATE', variant: 'var_a' },
      ],
      rawFlags: [],
    },
    redactions: [],
    checksum: 'checksum_a',
  };

  const incidentSnapshot: BlackBoxSnapshot = {
    schemaVersion: '1.0.0',
    id: 'snap_incident_02',
    createdAt: new Date().toISOString(),
    environment: { keyPrefix: 'ser.incident...' },
    source: {
      capturedBy: 'cli',
      clientVersion: '1.0.0',
      flagsmithApiUrl: 'http://localhost:8000/api/v1/',
    },
    evaluation: {
      mode: 'identity',
      identity: {
        identifier: 'user_incident',
        traits: { region: 'EU', tier: 'enterprise', loyaltyScore: 95 },
      },
      flags: [
        { name: 'checkout_v2', enabled: true, value: null },
        { name: 'legacy_tax_calculator', enabled: false, value: null },
        { name: 'discount_rate', enabled: true, value: 0.25, type: 'MULTIVARIATE', variant: 'var_b' },
        { name: 'new_experimental_gate', enabled: true, value: 'beta' },
      ],
      rawFlags: [],
    },
    redactions: [],
    checksum: 'checksum_b',
  };

  // 1. Identical snapshot comparison
  {
    process.stdout.write('  • Diffing identical snapshots returns identical=true... ');
    const diff = diffSnapshots(baseSnapshot, baseSnapshot);
    assert.strictEqual(diff.identical, true);
    assert.strictEqual(diff.summary.flagsChanged, 0);
    assert.strictEqual(diff.summary.traitsChanged, 0);
    assert.strictEqual(diff.rootCauseSuspects.length, 0);
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 2. Incident vs Baseline diff detection
  {
    process.stdout.write('  • Diffing Incident vs Baseline detects flipped flags and trait drift... ');
    const diff = diffSnapshots(baseSnapshot, incidentSnapshot);
    assert.strictEqual(diff.identical, false);
    assert.strictEqual(diff.summary.flagsChanged, 3); // checkout_v2, legacy_tax_calculator, discount_rate
    assert.strictEqual(diff.summary.flagsAdded, 1); // new_experimental_gate
    assert.strictEqual(diff.summary.traitsChanged, 2); // region, tier
    assert.strictEqual(diff.summary.traitsAdded, 1); // loyaltyScore

    // Check root cause suspects
    const suspects = diff.rootCauseSuspects.join(' ');
    assert.ok(suspects.includes('checkout_v2'));
    assert.ok(suspects.includes('legacy_tax_calculator'));
    assert.ok(suspects.includes('discount_rate'));
    assert.ok(suspects.includes('new_experimental_gate'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 3. Replay Audit Telemetry & Endpoint
  {
    process.stdout.write('  • Replay server records request telemetry and serves /blackbox/audit... ');
    const server = new ReplayServer({
      snapshot: incidentSnapshot,
      port: 8794,
      host: '127.0.0.1',
      silent: true,
    });
    const info = await server.start();

    // Query matching identity
    await fetch(`${info.url}identities/?identifier=user_incident`);

    // Query drifting identity
    await fetch(`${info.url}identities/?identifier=random_visitor_99`);

    // Fetch audit endpoint
    const auditRes = await fetch(`http://127.0.0.1:8794/blackbox/audit`);
    assert.strictEqual(auditRes.status, 200);
    const audit = (await auditRes.json()) as any;

    assert.strictEqual(audit.totalRequests, 2);
    assert.strictEqual(audit.matchedRequests, 1);
    assert.strictEqual(audit.driftedRequests, 1);
    assert.ok(audit.uniqueIdentitiesRequested.includes('user_incident'));
    assert.ok(audit.uniqueIdentitiesRequested.includes('random_visitor_99'));

    const driftEntry = audit.recentEntries.find((e: any) => e.requestedIdentifier === 'random_visitor_99');
    assert.ok(driftEntry.driftWarning && driftEntry.driftWarning.includes('Identity drift'));

    await server.stop();
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 4. Read-Only Identity Capture Safety
  {
    process.stdout.write('  • Safe non-mutating identity capture via GET /identities/?identifier=... ');
    const mock = new MockFlagsmithServer({ port: 8904 });
    const mockInfo = await mock.start();

    const client = new FlagsmithClient({
      apiUrl: mockInfo.url,
      environmentKey: 'ser.test_key',
    });

    // Test read-only query
    const res = await client.getIdentityFlags('eur_customer_442', undefined, true);
    assert.strictEqual(res.identity?.identifier, 'eur_customer_442');
    assert.strictEqual(res.identity?.traits.region, 'EU');
    assert.strictEqual(res.flags.length, 4);

    // Test rejection when traits are passed with read-only
    let rejected = false;
    try {
      await client.getIdentityFlags('eur_customer_442', { should_fail: true }, true);
    } catch (err) {
      rejected = true;
      assert.ok((err as Error).message.includes('Read-only capture error'));
    }
    assert.strictEqual(rejected, true, 'Must reject mutating traits in read-only mode');

    await mock.stop();
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 5. Key-order insensitivity in diffSnapshots
  {
    process.stdout.write('  • Diff engine ignores object key ordering differences in traits/configs... ');
    const snapKeyOrderA = structuredClone(baseSnapshot);
    const snapKeyOrderB = structuredClone(baseSnapshot);
    snapKeyOrderA.evaluation.identity!.traits = { meta: { a: 1, b: 2 } };
    snapKeyOrderB.evaluation.identity!.traits = { meta: { b: 2, a: 1 } };
    const diff = diffSnapshots(snapKeyOrderA, snapKeyOrderB);
    assert.strictEqual(diff.identical, true, 'Structurally identical nested objects must not report diff');
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 6. Concurrent Replay Requests & Environment-Document Audit
  {
    process.stdout.write('  • Concurrent replay requests (20 parallel) + environment-document audit... ');
    const server = new ReplayServer({
      snapshot: incidentSnapshot,
      port: 0, // OS-assigned ephemeral port
      host: '127.0.0.1',
      silent: true,
    });
    const info = await server.start();
    assert.ok(info.port > 0, 'OS-assigned port must be > 0');

    const requests = Array.from({ length: 20 }, (_, i) =>
      i % 2 === 0
        ? fetch(`${info.url}identities/?identifier=user_incident`)
        : fetch(`${info.url}environment-document/`)
    );
    const responses = await Promise.all(requests);
    for (const r of responses) {
      assert.strictEqual(r.status, 200);
    }

    const audit = server.getAuditTracker().getSummary();
    assert.strictEqual(audit.totalRequests, 20);
    assert.strictEqual(audit.matchedRequests, 10);
    assert.strictEqual(audit.driftedRequests, 10);

    await server.stop();
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 7. Oversized POST Payload Rejection (HTTP 413)
  {
    process.stdout.write('  • Oversized POST payload (>1MB) rejected with HTTP 413... ');
    const server = new ReplayServer({
      snapshot: incidentSnapshot,
      port: 0,
      host: '127.0.0.1',
      silent: true,
    });
    const info = await server.start();

    const oversizedBody = JSON.stringify({ identifier: 'user_incident', padding: 'x'.repeat(1024 * 1024 + 100) });
    const res = await fetch(`${info.url}identities/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedBody,
    });
    assert.strictEqual(res.status, 413);

    await server.stop();
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 8. Default identity capture (no traits) must NOT send mutating POST requests
  {
    process.stdout.write('  • Default identity capture uses read-only GET (zero POST mutations)... ');
    const http = await import('node:http');
    const { captureSnapshot } = await import('../../src/snapshot/capture.js');

    const observedMethods: string[] = [];
    const spyServer = http.createServer((req, res) => {
      observedMethods.push(req.method || 'UNKNOWN');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          identifier: 'eur_customer_442',
          flags: [{ id: 1, feature: { id: 1, name: 'checkout_v2', type: 'STANDARD' }, enabled: true, feature_state_value: null }],
          traits: [
            { trait_key: 'region', trait_value: 'EU' },
            { trait_key: 'sessionToken', trait_value: 'secret_abc' },
          ],
        })
      );
    });

    await new Promise<void>((resolve) => spyServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = spyServer.address() as any;

    const { snapshot } = await captureSnapshot({
      config: {
        flagsmithApiUrl: `http://127.0.0.1:${addr.port}/api/v1/`,
        environmentKey: 'ser.spy_key',
        storageDir: '.blackbox/test-snapshots',
        replayPort: 8787,
        replayHost: '127.0.0.1',
        redactTraits: ['token', 'secret'],
        strictChecksum: true,
      },
      identity: 'eur_customer_442',
    });

    assert.deepStrictEqual(observedMethods, ['GET'], 'Default identity capture without traits must only issue GET');
    assert.strictEqual(snapshot.evaluation.identity?.traits.region, 'EU');
    assert.strictEqual(snapshot.evaluation.identity?.traits.sessionToken, '[REDACTED]');

    spyServer.closeAllConnections?.();
    await new Promise<void>((resolve) => spyServer.close(() => resolve()));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 9. Malformed upstream Flagsmith responses fail with clear protocol error
  {
    process.stdout.write('  • Malformed upstream Flagsmith responses throw clear protocol errors... ');
    const http = await import('node:http');
    const badServer = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ unexpected: 'object_instead_of_array' }));
    });
    await new Promise<void>((resolve) => badServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = badServer.address() as any;

    const client = new FlagsmithClient({
      apiUrl: `http://127.0.0.1:${addr.port}/api/v1/`,
      environmentKey: 'ser.bad_key',
    });

    let envRejected = false;
    try {
      await client.getEnvironmentFlags();
    } catch (err) {
      envRejected = true;
      assert.ok((err as Error).message.includes('Invalid Flagsmith response'));
    }
    assert.strictEqual(envRejected, true);

    let idRejected = false;
    try {
      await client.getIdentityFlags('user_1', undefined, true);
    } catch (err) {
      idRejected = true;
      assert.ok((err as Error).message.includes('Invalid Flagsmith response'));
    }
    assert.strictEqual(idRejected, true);

    badServer.closeAllConnections?.();
    await new Promise<void>((resolve) => badServer.close(() => resolve()));
    passed++;
    console.log(pc.green('PASSED'));
  }

  // 10. formatDiffMarkdown output verification
  {
    process.stdout.write('  • Markdown report formatting for incident pull-requests/issues... ');
    const diff = diffSnapshots(baseSnapshot, incidentSnapshot);
    const md = formatDiffMarkdown(diff);

    assert.ok(md.includes('### 🔍 BlackBox Snapshot Diff Report'));
    assert.ok(md.includes('snap_base_01'));
    assert.ok(md.includes('snap_incident_02'));
    assert.ok(md.includes('| Flag Name | State Before | State After |'));
    assert.ok(md.includes('checkout_v2'));
    assert.ok(md.includes('legacy_tax_calculator'));
    assert.ok(md.includes('Trait Delta'));
    assert.ok(md.includes('loyaltyScore'));
    assert.ok(md.includes('Candidate Root-Cause Suspects'));
    passed++;
    console.log(pc.green('PASSED'));
  }

  return passed;
}
