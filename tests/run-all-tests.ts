import pc from 'picocolors';
import { runSecurityAndSchemaTests } from './unit/security-and-schema.test.js';
import { runReplayAndFidelityTests } from './unit/replay-and-fidelity.test.js';
import { runCheckoutDemoTests } from './unit/checkout-demo.test.js';
import { runDiffAndDriftTests } from './unit/diff-and-drift.test.js';
import { runRegressionRunnerTests } from './unit/regression-runner.test.js';
import { runRealFlagsmithIntegrationTests } from './integration/real-flagsmith.test.js';

async function main() {
  console.log(pc.bold(pc.blue('\n======================================================')));
  console.log(pc.bold(pc.blue('       BLACKBOX COMPREHENSIVE TEST RUNNER             ')));
  console.log(pc.bold(pc.blue('======================================================')));

  const start = Date.now();
  let totalUnitPassed = 0;

  try {
    const s1 = await runSecurityAndSchemaTests();
    totalUnitPassed += s1;

    const s2 = await runReplayAndFidelityTests();
    totalUnitPassed += s2;

    const s3 = await runCheckoutDemoTests();
    totalUnitPassed += s3;

    const s5 = await runDiffAndDriftTests();
    totalUnitPassed += s5;

    const s6 = await runRegressionRunnerTests();
    totalUnitPassed += s6;

    const s4 = await runRealFlagsmithIntegrationTests();

    const elapsed = ((Date.now() - start) / 1000).toFixed(2);

    console.log(pc.bold(pc.blue('======================================================')));
    console.log(pc.bold(pc.green(`✔ ALL ${totalUnitPassed} UNIT & MOCK REPLAY TESTS PASSED (${elapsed}s)`)));

    if (s4.skipped) {
      console.log(pc.yellow(`ℹ Real Flagsmith Integration Tests: SKIPPED (${s4.reason})`));
    } else {
      console.log(pc.green(`✔ Real Flagsmith Integration Tests: ${s4.passed} PASSED`));
    }
    console.log(pc.bold(pc.blue('======================================================\n')));
  } catch (err) {
    console.error(pc.red(`\n✖ Test Suite Failed: ${(err as Error).message}`));
    console.error((err as Error).stack);
    process.exit(1);
  }
}

main();
