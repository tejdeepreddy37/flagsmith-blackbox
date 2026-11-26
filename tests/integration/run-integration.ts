import { runRealFlagsmithIntegrationTests } from './real-flagsmith.test.js';

runRealFlagsmithIntegrationTests().then((res) => {
  if (res.skipped) {
    process.exit(0);
  }
  if (!res.executed) {
    process.exit(1);
  }
});
