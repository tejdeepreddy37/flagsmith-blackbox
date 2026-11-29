import { spawn } from 'node:child_process';
import { ReplayServer } from '../replay/replay-server.js';
import type { BlackBoxSnapshot } from '../core/types.js';
import type { ReplayAuditSummary } from '../investigation/audit.js';

export interface RegressionTestOptions {
  snapshot: BlackBoxSnapshot;
  command: string;
  port?: number;
  host?: string;
  urlEnv?: string;
  timeoutMs?: number;
  silent?: boolean;
  requireReplayHits?: boolean;
}

export interface RegressionTestResult {
  passed: boolean;
  exitCode: number;
  durationMs: number;
  command: string;
  replayUrl: string;
  auditSummary: ReplayAuditSummary;
  failureReason?: string;
}

/**
 * Executes an arbitrary test suite or application script under exact replayed incident conditions.
 * Automatically provisions an ephemeral ReplayServer (port 0 OS-assigned by default), injects the
 * FLAGSMITH_API_URL environment variable into the child process, asserts exit code, and shuts down cleanly.
 */
export async function runRegressionTest(options: RegressionTestOptions): Promise<RegressionTestResult> {
  if (!options.command || !options.command.trim()) {
    throw new Error('Regression test error: test command string cannot be empty.');
  }

  const host = options.host || '127.0.0.1';
  const port = options.port ?? 0; // 0 = OS-assigned collision-free ephemeral port
  const urlEnv = options.urlEnv || 'FLAGSMITH_API_URL';
  const timeoutMs = options.timeoutMs || 30000;

  const server = new ReplayServer({
    snapshot: options.snapshot,
    port,
    host,
    silent: true,
  });

  const replayInfo = await server.start();
  const startTime = Date.now();

  try {
    const childEnv = {
      ...process.env,
      [urlEnv]: replayInfo.url,
      FLAGSMITH_ENVIRONMENT_KEY: 'blackbox_replay_key',
      BLACKBOX_REPLAY_ACTIVE: 'true',
      BLACKBOX_SNAPSHOT_ID: options.snapshot.id,
      BLACKBOX_IDENTITY: options.snapshot.evaluation.identity?.identifier || '',
    };

    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(options.command, {
        shell: true,
        env: childEnv,
        stdio: options.silent ? 'ignore' : 'inherit',
      });

      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
          setTimeout(() => {
            try { child.kill('SIGKILL'); } catch {}
          }, 1000).unref();
        } catch {}
        reject(new Error(`Regression test timed out after ${timeoutMs}ms: '${options.command}'`));
      }, timeoutMs);

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code ?? 1);
      });
    });

    const durationMs = Date.now() - startTime;
    const auditSummary = server.getAuditTracker().getSummary(options.snapshot.evaluation.identity?.identifier);

    let passed = exitCode === 0;
    let failureReason: string | undefined;

    if (passed && options.requireReplayHits) {
      if (auditSummary.functionalRequests === 0) {
        passed = false;
        if (auditSummary.documentRequests > 0) {
          failureReason = `Strict mode: Test command only downloaded the environment document (${auditSummary.documentRequests} document request(s)) without making observable feature-flag evaluation requests. In local evaluation mode, in-process SDK flag evaluations are unobservable over HTTP. Strict verification requires observable evaluation endpoints (/api/v1/flags/ or /api/v1/identities/).`;
        } else if (auditSummary.analyticsRequests > 0) {
          failureReason = `Strict mode: Test command only sent ${auditSummary.analyticsRequests} telemetry/analytics request(s) without evaluating any functional feature flags against the Replay Server.`;
        } else {
          failureReason = 'Strict mode: Test command exited 0 without making any requests to the BlackBox Replay Server.';
        }
      } else if (auditSummary.matchedFunctionalRequests === 0) {
        passed = false;
        failureReason = `Strict mode: Test command made ${auditSummary.functionalRequests} functional request(s), but 0 matched the snapshot context (identity/mode drift detected).`;
      } else if (auditSummary.driftedRequests > 0) {
        passed = false;
        failureReason = `Strict mode: Context drift detected (${auditSummary.driftedRequests} unmatched/drifted request(s) out of ${auditSummary.totalRequests}). All replay evaluations must match the snapshot context.`;
      }
    } else if (!passed) {
      failureReason = `Test command failed with exit code ${exitCode}`;
    }

    return {
      passed,
      exitCode,
      durationMs,
      command: options.command,
      replayUrl: replayInfo.url,
      auditSummary,
      failureReason,
    };
  } finally {
    await server.stop();
  }
}
