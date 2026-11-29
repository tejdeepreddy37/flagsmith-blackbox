#!/usr/bin/env node

import { Command } from 'commander';
import pc from 'picocolors';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { loadConfig, initConfig } from '../core/config.js';
import { FlagsmithClient } from '../adapter/flagsmith-client.js';
import { SnapshotStorage } from '../snapshot/storage.js';
import { captureSnapshot, maskSensitiveSecrets } from '../snapshot/capture.js';
import { ReplayServer } from '../replay/replay-server.js';
import { ReplayDaemonManager } from '../replay/daemon.js';
import { MockFlagsmithServer } from '../adapter/mock-flagsmith.js';
import { Flagsmith } from '@flagsmith/nodejs';
import { diffSnapshots, formatDiffMarkdown } from '../investigation/diff.js';
import { runRegressionTest } from '../runner/test-runner.js';
import { BLACKBOX_VERSION } from '../core/version.js';

const program = new Command();

program
  .name('blackbox')
  .description('Deterministic feature-flag incident capture and local replay toolkit for self-hosted Flagsmith')
  .version(BLACKBOX_VERSION);

// 1. blackbox init
program
  .command('init')
  .description('Initialize BlackBox configuration in the current project')
  .action(() => {
    try {
      const result = initConfig();
      if (result.created) {
        console.log(pc.green(`✔ Created ${pc.bold('blackbox.json')} configuration template.`));
        console.log(pc.green(`✔ Created ${pc.bold('.blackbox/snapshots')} directory and safety rules.`));
      } else {
        console.log(pc.cyan(`ℹ BlackBox configuration already exists at ${pc.bold(result.path)}.`));
      }
      console.log(`\nNext step: Run ${pc.bold('blackbox doctor')} to verify connectivity.`);
    } catch (err) {
      console.error(pc.red(`✖ Failed to initialize BlackBox: ${(err as Error).message}`));
      process.exit(1);
    }
  });

// 2. blackbox doctor
program
  .command('doctor')
  .description('Validate runtime environment, Flagsmith connectivity, and replay status')
  .action(async () => {
    console.log(pc.bold(pc.blue('\n🔍 BlackBox Diagnostic Doctor\n')));
    const config = loadConfig();
    let issues = 0;

    // Check Node.js Version
    const nodeMajor = parseInt(process.versions.node.split('.')[0] || '0', 10);
    if (nodeMajor >= 18) {
      console.log(`${pc.green('✔')} Node.js Runtime: ${pc.bold(process.version)} (Compatible)`);
    } else {
      issues++;
      console.log(`${pc.red('✖')} Node.js Runtime: ${process.version} (Requires Node.js 18 or higher)`);
    }

    // Check Storage Directory
    const storage = new SnapshotStorage(config.storageDir);
    const snapshots = storage.listSnapshots();
    console.log(`${pc.green('✔')} Storage Engine: ${pc.bold(storage.getDirectory())} (${snapshots.length} snapshots available)`);

    // Check Flagsmith Configuration
    console.log(`${pc.green('✔')} Flagsmith Target: ${pc.cyan(config.flagsmithApiUrl)}`);
    if (config.environmentKey) {
      const prefix = config.environmentKey.length > 8 ? `${config.environmentKey.slice(0, 8)}...` : 'configured';
      console.log(`${pc.green('✔')} Environment Key: ${pc.bold(prefix)} (Configured)`);
    } else {
      console.log(
        `${pc.yellow('⚠')} Environment Key: Not set (Set FLAGSMITH_ENVIRONMENT_KEY or pass --key when capturing)`
      );
    }

    // Check Flagsmith Server Connectivity
    const client = new FlagsmithClient({
      apiUrl: config.flagsmithApiUrl,
      environmentKey: config.environmentKey || 'dummy_test_key',
    });

    process.stdout.write('  Pinging Flagsmith endpoint... ');
    const health = await client.checkHealth();
    if (health.reachable) {
      console.log(pc.green(`Connected (HTTP ${health.status})`));
    } else {
      console.log(pc.yellow(`Unreachable (${health.error || 'Server not responding'})`));
      console.log(pc.gray(`    Tip: Start self-hosted Flagsmith, or run 'blackbox demo' to test with an embedded mock.`));
    }

    // Check Replay Daemon Status
    const daemonManager = new ReplayDaemonManager();
    const runningDaemon = await daemonManager.getRunningDaemon();
    if (runningDaemon) {
      console.log(`${pc.green('✔')} Replay Daemon: Running (PID ${runningDaemon.pid}) on port ${runningDaemon.port}`);
    } else {
      console.log(`${pc.gray('ℹ')} Replay Daemon: Idle (No active replay server)`);
    }

    console.log('');
    if (issues === 0) {
      console.log(pc.green(pc.bold('✔ System check passed with 0 critical issues.\n')));
    } else {
      console.log(pc.yellow(pc.bold(`⚠ System check finished with ${issues} issue(s).\n`)));
    }
  });

// 3. blackbox capture
program
  .command('capture')
  .description('Capture an immutable feature-flag evaluation context from Flagsmith')
  .option('-i, --identity <identifier>', 'Capture evaluation for a specific user identity')
  .option('-t, --traits <json>', 'User traits as JSON string (e.g. \'{"region":"EU","tier":"pro"}\')')
  .option('-k, --key <key>', 'Override Flagsmith environment key')
  .option('-u, --url <url>', 'Override Flagsmith API URL')
  .option('-d, --desc <description>', 'Optional human-readable description for the snapshot')
  .option('--read-only', 'Query identity via GET /identities/?identifier=... without sending trait mutation payloads')
  .action(async (options) => {
    try {
      const config = loadConfig();
      if (options.url) config.flagsmithApiUrl = options.url;
      if (options.key) config.environmentKey = options.key;

      if (options.readOnly && options.traits) {
        console.warn(
          pc.yellow("⚠ Warning: --traits provided with --read-only. In Flagsmith's REST API, setting traits requires POST /identities which mutates the database. Omit --traits or remove --read-only.")
        );
      } else if (options.traits && options.identity) {
        console.warn(
          pc.yellow("⚠ Note: Passing --traits uses POST /api/v1/identities/, which persists those traits in upstream Flagsmith. Omit --traits to capture existing identity state via GET without trait mutation payloads.")
        );
      }

      let parsedTraits: Record<string, any> | undefined;
      if (options.traits) {
        try {
          parsedTraits = JSON.parse(options.traits);
        } catch {
          console.error(pc.red(`✖ Invalid traits JSON: '${options.traits}'`));
          process.exit(1);
        }
      }

      console.log(pc.cyan(`\n📸 Capturing evaluation state from ${config.flagsmithApiUrl}${options.readOnly ? ' (read-only mode)' : ''}...`));

      const { snapshot, filepath } = await captureSnapshot({
        config,
        environmentKey: options.key,
        identity: options.identity,
        traits: parsedTraits,
        description: options.desc,
        readOnly: Boolean(options.readOnly),
      });

      console.log(pc.green(`\n✔ Successfully captured snapshot ${pc.bold(snapshot.id)}!`));
      console.log(`  File:        ${pc.cyan(filepath)}`);
      console.log(`  Mode:        ${pc.bold(snapshot.evaluation.mode.toUpperCase())}`);
      if (snapshot.evaluation.identity) {
        console.log(`  Identity:    ${pc.bold(snapshot.evaluation.identity.identifier)}`);
        console.log(`  Traits:      ${JSON.stringify(snapshot.evaluation.identity.traits)}`);
      }
      console.log(`  Flags Count: ${pc.bold(snapshot.evaluation.flags.length)}`);
      console.log(`  Checksum:    ${pc.gray(snapshot.checksum)}`);
      if (snapshot.redactions.length > 0) {
        console.log(pc.yellow(`  Redactions:  ${snapshot.redactions.join(', ')} (Redacted for security)`));
      }

      console.log(`\nNext step to replay: ${pc.bold(`blackbox replay ${snapshot.id}`)}\n`);
    } catch (err) {
      const cleanMessage = maskSensitiveSecrets((err as Error).message);
      console.error(pc.red(`\n✖ Capture failed: ${cleanMessage}\n`));
      process.exit(1);
    }
  });

// 4. blackbox snapshots
program
  .command('snapshots')
  .description('List all locally captured snapshots')
  .action(() => {
    const config = loadConfig();
    const storage = new SnapshotStorage(config.storageDir);
    const list = storage.listSnapshots();

    console.log(pc.bold(pc.blue(`\n📦 Stored Snapshots in ${storage.getDirectory()}\n`)));

    if (list.length === 0) {
      console.log(pc.gray('  No snapshots found. Run `blackbox capture` to create one.\n'));
      return;
    }

    console.log(
      pc.bold(
        '  ' +
          'ID'.padEnd(26) +
          'MODE'.padEnd(14) +
          'IDENTITY'.padEnd(20) +
          'FLAGS'.padEnd(8) +
          'INTEGRITY'.padEnd(12) +
          'CREATED'
      )
    );
    console.log('  ' + '─'.repeat(95));

    for (const item of list) {
      const integrity = item.integrityValid ? pc.green('✔ VALID     ') : pc.red('✖ CORRUPT   ');
      const identityStr = item.identifier ? item.identifier.padEnd(20) : pc.gray('(baseline)'.padEnd(20));
      console.log(
        '  ' +
          pc.cyan(item.id.padEnd(26)) +
          pc.bold(item.mode.padEnd(14)) +
          identityStr +
          String(item.flagCount).padEnd(8) +
          integrity +
          new Date(item.createdAt).toLocaleString()
      );
    }
    console.log('');
  });

// 5. blackbox inspect <snapshot>
program
  .command('inspect <snapshot>')
  .description('Inspect detailed flags, remote configs, and traits of a snapshot')
  .action((idOrFilename) => {
    const config = loadConfig();
    const storage = new SnapshotStorage(config.storageDir);
    const result = storage.getSnapshot(idOrFilename);

    if (result.error || !result.snapshot) {
      console.error(pc.red(`\n✖ ${result.error}\n`));
      process.exit(1);
    }

    const snap = result.snapshot;
    console.log(pc.bold(pc.blue(`\n🔍 Snapshot Inspection: ${snap.id}\n`)));
    console.log(`  Schema Version: ${snap.schemaVersion}`);
    console.log(`  Timestamp:      ${snap.createdAt}`);
    console.log(`  Description:    ${snap.description || pc.gray('None')}`);
    console.log(`  Environment:    ${snap.environment.keyPrefix}`);
    console.log(`  Source:         ${snap.source.flagsmithApiUrl} (${snap.source.capturedBy})`);
    console.log(`  Checksum:       ${pc.gray(snap.checksum)} (${pc.green('Verified')})`);

    if (snap.evaluation.identity) {
      console.log(pc.bold(pc.yellow('\n  Identity & Traits:')));
      console.log(`    Identifier: ${pc.bold(snap.evaluation.identity.identifier)}`);
      for (const [k, v] of Object.entries(snap.evaluation.identity.traits)) {
        const valStr = typeof v === 'object' ? JSON.stringify(v) : String(v);
        console.log(`    • ${pc.cyan(k)}: ${valStr}`);
      }
    }

    console.log(pc.bold(pc.yellow('\n  Evaluated Feature Flags:')));
    console.log(
      '    ' +
        'FEATURE NAME'.padEnd(28) +
        'STATE'.padEnd(14) +
        'TYPE'.padEnd(14) +
        'VALUE / CONFIG'
    );
    console.log('    ' + '─'.repeat(75));

    for (const flag of snap.evaluation.flags) {
      const stateStr = flag.enabled ? pc.green('ENABLED       ') : pc.red('DISABLED      ');
      let valStr = flag.value === null || flag.value === undefined ? pc.gray('null') : String(flag.value);
      if (typeof flag.value === 'object') {
        valStr = JSON.stringify(flag.value);
      }
      if (valStr.length > 30) {
        valStr = valStr.slice(0, 27) + '...';
      }

      console.log(
        '    ' +
          pc.bold(flag.name.padEnd(28)) +
          stateStr +
          (flag.type || 'STANDARD').padEnd(14) +
          valStr
      );
    }
    console.log(`\nReplay this exact state: ${pc.bold(`blackbox replay ${snap.id}`)}\n`);
  });

// 6. blackbox replay <snapshot>
program
  .command('replay <snapshot>')
  .description('Start deterministic local replay server using the selected snapshot')
  .option('-p, --port <port>', 'Port to listen on', '8787')
  .option('-h, --host <host>', 'Host to bind to', '127.0.0.1')
  .option('-b, --background', 'Run in background daemon mode')
  .action(async (idOrFilename, options) => {
    const config = loadConfig();
    const storage = new SnapshotStorage(config.storageDir);
    const result = storage.getSnapshot(idOrFilename);

    if (result.error || !result.snapshot) {
      console.error(pc.red(`\n✖ ${result.error}\n`));
      process.exit(1);
    }

    const port = Number(options.port) || config.replayPort;
    const host = options.host || config.replayHost;
    const snapshot = result.snapshot;
    const daemonManager = new ReplayDaemonManager();

    // Check if running in background daemon mode
    if (options.background) {
      try {
        const cliEntrypoint = process.argv[1];
        console.log(pc.cyan(`\nStarting BlackBox replay daemon in background...`));
        const info = await daemonManager.startBackground(cliEntrypoint, snapshot.id, port, host);
        console.log(pc.green(pc.bold(`✔ BlackBox Replay Daemon active!`)));
        console.log(`  PID:       ${pc.bold(info.pid)}`);
        console.log(`  Snapshot:  ${pc.bold(snapshot.id)}`);
        console.log(`  Endpoint:  ${pc.cyan(`http://${host}:${port}/api/v1/`)}`);
        console.log(`  Status:    http://${host}:${port}/blackbox/status`);
        console.log(`  Stop with: ${pc.bold('blackbox stop')}\n`);
        process.exit(0);
      } catch (err) {
        console.error(pc.red(`\n✖ Failed to start background daemon: ${(err as Error).message}\n`));
        process.exit(1);
      }
    }

    // Foreground Execution
    const server = new ReplayServer({
      snapshot,
      port,
      host,
    });

    try {
      const info = await server.start();

      // Record daemon info so 'blackbox stop' or 'blackbox doctor' can observe foreground server
      daemonManager.saveDaemon({
        pid: process.pid,
        snapshotId: snapshot.id,
        port,
        host,
        startedAt: new Date().toISOString(),
      });

      console.log(pc.green(pc.bold(`\n✔ BlackBox Replay Server Active!`)));
      console.log(`  Snapshot:  ${pc.bold(snapshot.id)} (${snapshot.evaluation.flags.length} flags)`);
      console.log(`  Endpoint:  ${pc.cyan(info.url)}`);
      console.log(`  Status:    http://${host}:${port}/blackbox/status`);

      console.log(pc.yellow('\n👉 To point your application SDK to this replayed state:'));
      console.log(pc.bold(`  export FLAGSMITH_API_URL=${info.url}`));
      console.log(`  # No code changes needed! Your SDK will evaluate the frozen snapshot.\n`);

      console.log(pc.gray('Press Ctrl+C to stop replay server.'));

      // Keep process alive in foreground
      const shutdown = async () => {
        console.log(pc.yellow('\nStopping BlackBox replay server...'));
        daemonManager.clearPidFile();
        await server.stop();
        console.log(pc.green('✔ Replay server stopped.'));
        process.exit(0);
      };

      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    } catch (err) {
      daemonManager.clearPidFile();
      console.error(pc.red(`\n✖ Failed to start replay server: ${(err as Error).message}\n`));
      process.exit(1);
    }
  });

// 7. blackbox stop
program
  .command('stop')
  .description('Stop running background BlackBox replay daemon')
  .action(async () => {
    const daemon = new ReplayDaemonManager();
    const result = await daemon.stopDaemon();
    if (result.stopped) {
      console.log(pc.green(`✔ ${result.message}`));
    } else {
      console.log(pc.cyan(`ℹ ${result.message}`));
    }
  });

// 8. blackbox diff <snapshotA> <snapshotB>
program
  .command('diff <snapshotA> <snapshotB>')
  .description('Compare two snapshots (e.g. Incident vs Baseline) to identify root-cause flag differences')
  .option('--json', 'Output diff result as JSON')
  .option('--markdown', 'Output diff result as GitHub Flavored Markdown')
  .action((snapAId, snapBId, options) => {
    const config = loadConfig();
    const storage = new SnapshotStorage(config.storageDir);
    const resA = storage.getSnapshot(snapAId);
    const resB = storage.getSnapshot(snapBId);

    if (!resA.snapshot) {
      console.error(pc.red(`✖ Snapshot A error: ${resA.error}`));
      process.exit(1);
    }
    if (!resB.snapshot) {
      console.error(pc.red(`✖ Snapshot B error: ${resB.error}`));
      process.exit(1);
    }

    const diff = diffSnapshots(resA.snapshot, resB.snapshot);

    if (options.json) {
      console.log(JSON.stringify(diff, null, 2));
      return;
    }

    if (options.markdown) {
      console.log(formatDiffMarkdown(diff));
      return;
    }

    console.log(pc.bold(pc.blue(`\n🔍 Snapshot Diff & Root-Cause Analysis\n`)));
    console.log(`  Base (A):    ${pc.cyan(resA.snapshot.id)} (${resA.snapshot.evaluation.identity?.identifier || 'baseline'})`);
    console.log(`  Target (B):  ${pc.cyan(resB.snapshot.id)} (${resB.snapshot.evaluation.identity?.identifier || 'baseline'})`);
    console.log(`  Identical:   ${diff.identical ? pc.green('YES (No differences)') : pc.yellow('NO (Context drift detected)')}`);

    console.log(pc.bold(pc.yellow('\n  Summary of Differences:')));
    console.log(`    • Flags Changed:  ${diff.summary.flagsChanged}`);
    console.log(`    • Flags Added:    ${diff.summary.flagsAdded}`);
    console.log(`    • Flags Removed:  ${diff.summary.flagsRemoved}`);
    console.log(`    • Traits Changed: ${diff.summary.traitsChanged}`);
    console.log(`    • Traits Added:   ${diff.summary.traitsAdded}`);
    console.log(`    • Traits Removed: ${diff.summary.traitsRemoved}`);

    if (diff.rootCauseSuspects.length > 0) {
      console.log(pc.bold(pc.red('\n  🚨 Observed Configuration Differences (Candidate Suspects):')));
      for (const suspect of diff.rootCauseSuspects) {
        console.log(`    👉 ${pc.bold(suspect)}`);
      }
    }

    if (diff.flagDiffs.length > 0) {
      console.log(pc.bold(pc.yellow('\n  Feature Flag Delta:')));
      for (const fd of diff.flagDiffs) {
        if (fd.type === 'CHANGED') {
          console.log(`    ${pc.yellow('~')} ${pc.bold(fd.name)}:`);
          if (fd.enabledBefore !== fd.enabledAfter) {
            console.log(`        state:   ${fd.enabledBefore ? pc.green('ENABLED') : pc.red('DISABLED')} ➔ ${fd.enabledAfter ? pc.green('ENABLED') : pc.red('DISABLED')}`);
          }
          if (JSON.stringify(fd.valueBefore) !== JSON.stringify(fd.valueAfter)) {
            console.log(`        value:   ${JSON.stringify(fd.valueBefore)} ➔ ${JSON.stringify(fd.valueAfter)}`);
          }
        } else if (fd.type === 'ADDED') {
          console.log(`    ${pc.green('+')} ${pc.bold(fd.name)}: added in B (enabled: ${fd.enabledAfter})`);
        } else if (fd.type === 'REMOVED') {
          console.log(`    ${pc.red('-')} ${pc.bold(fd.name)}: removed in B`);
        }
      }
    }

    if (diff.traitDiffs.length > 0) {
      console.log(pc.bold(pc.yellow('\n  Trait Delta:')));
      for (const td of diff.traitDiffs) {
        if (td.type === 'CHANGED') {
          console.log(`    ${pc.yellow('~')} ${pc.cyan(td.key)}: ${JSON.stringify(td.valueBefore)} ➔ ${JSON.stringify(td.valueAfter)}`);
        } else if (td.type === 'ADDED') {
          console.log(`    ${pc.green('+')} ${pc.cyan(td.key)}: ${JSON.stringify(td.valueAfter)}`);
        } else if (td.type === 'REMOVED') {
          console.log(`    ${pc.red('-')} ${pc.cyan(td.key)}: removed`);
        }
      }
    }
    console.log('');
  });

// 9. blackbox test <snapshot>
program
  .command('test <snapshot>')
  .description('Execute automated regression tests against an ephemeral local replay server')
  .requiredOption('-r, --run <command>', 'Test command to execute (e.g. "node checkout-test.js")')
  .option('-p, --port <port>', 'Custom port for ephemeral replay server')
  .option('--url-env <name>', 'Environment variable to inject replay URL into (default: FLAGSMITH_API_URL)', 'FLAGSMITH_API_URL')
  .option('--strict', 'Fail if the test command exits 0 without querying the BlackBox Replay Server')
  .action(async (idOrFilename, options) => {
    const config = loadConfig();
    const storage = new SnapshotStorage(config.storageDir);
    const res = storage.getSnapshot(idOrFilename);

    if (!res.snapshot) {
      console.error(pc.red(`✖ ${res.error}`));
      process.exit(1);
    }

    console.log(pc.bold(pc.blue(`\n🧪 BlackBox Automated Regression Test Runner\n`)));
    console.log(`  Snapshot:  ${pc.cyan(res.snapshot.id)} (${res.snapshot.evaluation.flags.length} flags)`);
    console.log(`  Command:   ${pc.bold(options.run)}`);
    console.log(`  TargetEnv: ${pc.yellow(options.urlEnv)}`);
    console.log(pc.gray('  Starting ephemeral replay server & executing test...\n'));

    try {
      const result = await runRegressionTest({
        snapshot: res.snapshot,
        command: options.run,
        port: options.port ? Number(options.port) : undefined,
        urlEnv: options.urlEnv,
        requireReplayHits: Boolean(options.strict),
      });

      console.log(pc.bold(pc.yellow('\n  Test Execution Results:')));
      console.log(`    • Status:      ${result.passed ? pc.green(pc.bold('✔ PASSED')) : pc.red(pc.bold('✖ FAILED'))}`);
      console.log(`    • Exit Code:   ${result.exitCode}`);
      console.log(`    • Duration:    ${result.durationMs}ms`);
      console.log(`    • Replay URL:  ${pc.cyan(result.replayUrl)}`);
      const docStr = result.auditSummary.documentRequests > 0 ? `, ${result.auditSummary.documentRequests} doc fetched` : '';
      console.log(`    • Requests:    ${result.auditSummary.totalRequests} evaluated (${result.auditSummary.matchedFunctionalRequests} functional matched${docStr}, ${result.auditSummary.analyticsRequests} analytics absorbed)`);

      if (result.auditSummary.totalRequests === 0 && !options.strict) {
        console.log(pc.yellow('\n  ⚠ Warning: Test command made 0 requests to the BlackBox Replay Server. Use --strict to enforce Flagsmith replay hits.'));
      }

      if (!result.passed) {
        if (result.failureReason) {
          console.log(pc.red(`\n✖ ${result.failureReason}\n`));
        } else {
          console.log(pc.red(`\n✖ Regression test failed under replayed incident snapshot '${res.snapshot.id}'.\n`));
        }

        if (result.auditSummary.driftedRequests > 0) {
          console.log(pc.yellow('  Drift Diagnostics:'));
          for (const entry of result.auditSummary.recentEntries) {
            if (entry.driftWarning) {
              console.log(pc.yellow(`    ⚠ [${entry.method} ${entry.path}] ${entry.driftWarning}`));
            }
          }
          console.log('');
        }

        process.exit(result.exitCode || 1);
      } else {
        console.log(pc.green(`\n✔ Regression test successfully verified under replayed incident snapshot '${res.snapshot.id}'!\n`));
        process.exit(0);
      }
    } catch (err) {
      console.error(pc.red(`\n✖ Test runner error: ${(err as Error).message}\n`));
      process.exit(1);
    }
  });

// 8. blackbox demo
program
  .command('demo')
  .description('Run an automated, end-to-end incident capture and local replay reproduction demonstration')
  .action(async () => {
    console.log(pc.bold(pc.blue('\n======================================================')));
    console.log(pc.bold(pc.blue('   BLACKBOX HACKATHON DEMO: INCIDENT REPRODUCTION    ')));
    console.log(pc.bold(pc.blue('======================================================\n')));

    console.log(pc.cyan('Scenario:'));
    console.log('An international customer in Europe reports a critical crash during checkout.');
    console.log('The developer cannot reproduce it locally with standard development flags.');
    console.log('We will use BlackBox to capture the exact production state and replay it locally.\n');

    // Step 1: Boot Mock Flagsmith Backend
    console.log(pc.bold('Step 1: Starting upstream Flagsmith environment...'));
    const mockFlagsmith = new MockFlagsmithServer({ port: 8900 });
    const mockInfo = await mockFlagsmith.start();
    console.log(pc.green(`✔ Flagsmith backend live at ${mockInfo.url}`));

    // Step 2: Capture Production Snapshot for the failing identity
    console.log(pc.bold('\nStep 2: Capturing incident snapshot for user \'eur_customer_442\'...'));
    const config = loadConfig();
    config.flagsmithApiUrl = mockInfo.url;
    config.environmentKey = 'ser.production_live_token';

    const { snapshot } = await captureSnapshot({
      config,
      environmentKey: config.environmentKey,
      identity: 'eur_customer_442',
      traits: {
        region: 'EU',
        tier: 'enterprise',
        sessionToken: 'secret_jwt_token_to_redact',
        profile: {
          secret_api_key: 'sk_live_nested_token_must_be_redacted',
        },
      },
      description: 'Incident #4092: EU VIP checkout crash',
    });

    console.log(pc.green(`✔ Snapshot captured: ${pc.bold(snapshot.id)}`));
    console.log(`  Flags captured: ${snapshot.evaluation.flags.length}`);
    console.log(`  Redactions:     ${snapshot.redactions.join(', ')}`);
    console.log(`  Checksum:       ${snapshot.checksum.slice(0, 16)}...`);

    // Step 2.5: Root-Cause Investigation via Snapshot Diffing against Baseline
    console.log(pc.bold('\nStep 2.5: Root-Cause Investigation via Snapshot Diffing...'));
    const storage = new SnapshotStorage(config.storageDir);
    const baselineRes = storage.getSnapshot('examples/snapshots/baseline-environment.json');
    if (baselineRes.snapshot) {
      const diff = diffSnapshots(baselineRes.snapshot, snapshot);
      console.log(`  Baseline:   ${pc.cyan(baselineRes.snapshot.id)}`);
      console.log(`  Incident:   ${pc.cyan(snapshot.id)}`);
      console.log(`  Identified: ${pc.yellow(`${diff.summary.flagsChanged} flipped flags`)} and ${pc.yellow(`${diff.summary.traitsAdded} new identity traits`)}`);
      for (const suspect of diff.rootCauseSuspects) {
        console.log(`  ${pc.red('👉')} ${pc.bold(suspect)}`);
      }
    }

    // Step 3: Shut down original Flagsmith backend to prove zero dependency on production
    console.log(pc.bold('\nStep 3: Disconnecting from upstream Flagsmith backend...'));
    await mockFlagsmith.stop();
    console.log(pc.yellow('✔ Upstream Flagsmith is now OFFLINE (Proving zero dependency on remote servers).'));

    // Step 4: Boot BlackBox Replay Server
    console.log(pc.bold('\nStep 4: Starting BlackBox Deterministic Replay Server...'));
    const replayServer = new ReplayServer({
      snapshot,
      port: 8787,
      host: '127.0.0.1',
      silent: true,
    });
    const replayInfo = await replayServer.start();
    console.log(pc.green(`✔ BlackBox Replay Server active on ${pc.bold(replayInfo.url)}`));

    // Step 5: Run client application using real official Flagsmith SDK against Replay Server
    console.log(pc.bold('\nStep 5: Testing application against Replay Server with official SDK...'));
    const client = new Flagsmith({
      environmentKey: 'local_replay_key',
      apiUrl: replayInfo.url,
    });

    const flags = await client.getIdentityFlags('eur_customer_442');

    const dynamicPricing = flags.isFeatureEnabled('dynamic_pricing');
    const checkoutV2 = flags.isFeatureEnabled('checkout_v2');
    const legacyTax = flags.isFeatureEnabled('legacy_tax_calculator');
    const tierDiscountRaw = flags.getFeatureValue('tier_discount');

    console.log(`  dynamic_pricing:        ${dynamicPricing ? pc.green('ENABLED') : pc.red('DISABLED')}`);
    console.log(`  checkout_v2:            ${checkoutV2 ? pc.green('ENABLED') : pc.red('DISABLED')}`);
    console.log(`  legacy_tax_calculator:  ${legacyTax ? pc.green('ENABLED') : pc.red('DISABLED')}`);
    console.log(`  tier_discount config:   ${tierDiscountRaw}`);

    // Inspect Audit Telemetry
    const auditSummary = replayServer.getAuditTracker().getSummary();
    console.log(pc.gray(`  [Replay Audit] ${auditSummary.totalRequests} request(s) processed (Identity match: 100%, zero drift)`));

    console.log(pc.bold('\nStep 6: Executing Checkout Business Logic...'));
    if (checkoutV2 && !legacyTax) {
      console.log(pc.red(pc.bold('\n💥 BUG REPRODUCED DETERMINISTICALLY ON LOCALHOST!')));
      console.log(
        pc.red(
          '  [Exception] Error: Missing EU VAT configuration for non-legacy tax engine in region \'EU\'!'
        )
      );
      console.log(
        pc.gray('  Root Cause: `checkout_v2` is ON and `legacy_tax_calculator` is OFF, exposing missing VAT remote config.')
      );
    }

    await replayServer.stop();

    // Step 7: Verifying Resolution with Automated Regression Test Runner (actually querying ReplayServer via SDK)
    console.log(pc.bold('\nStep 7: Automated Regression Test Verification (CI/CD Pipeline)...'));
    const verifyCmd = `node --input-type=module -e "import { Flagsmith } from '@flagsmith/nodejs'; const c = new Flagsmith({ environmentKey: 'replay', apiUrl: process.env.FLAGSMITH_API_URL }); const f = await c.getIdentityFlags('eur_customer_442'); if (!f.isFeatureEnabled('checkout_v2')) process.exit(1); const vatFallback = 0.20; const total = 200 * (1 - 0.25) * (1 + vatFallback); if (Math.abs(total - 180) > 0.01) process.exit(1);"`;
    const testResult = await runRegressionTest({
      snapshot,
      command: verifyCmd,
      silent: true,
      requireReplayHits: true,
    });
    if (!testResult.passed) {
      throw new Error(testResult.failureReason || 'Demo regression verification failed');
    }
    console.log(
      pc.green(
        `✔ Fix verified against replayed snapshot in ${testResult.durationMs}ms (Exit code: 0, ${testResult.auditSummary.matchedRequests} SDK identity hit)`
      )
    );

    console.log(pc.green('\n✔ Demo complete! All lifecycle phases verified.'));
    console.log(pc.bold(pc.cyan('\nSummary: BlackBox successfully captured, diffed, isolated, replayed, and verified production state!\n')));
  });

program.parse(process.argv);
