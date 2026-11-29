# BlackBox — Optimized 2:30 Hackathon Demo Script

**Track 03:** Build on Open Source Flagsmith  
**Core Workflow:** `CAPTURE` ➔ `SNAPSHOT` ➔ `DIFF` ➔ `DISCONNECT` ➔ `REPLAY` ➔ `REPRODUCE` ➔ `FIX` ➔ `VERIFY`

---

## Recording Setup
* **Terminal Dimensions:** 100 columns × 32 rows, high-contrast dark theme.
* **Font:** SF Mono or JetBrains Mono, 16pt–18pt.
* **Rule:** Show the real CLI working immediately—no long installs, no reading the README, no slide decks.

---

## Timed Sequence & Commands

### ⏱️ 0:00 – 0:20 | Hook: The Pain & Immediate Proof
* **Narration:**
  > "We’ve all seen this: a production bug happens for one specific customer, flags get rolled back to mitigate it, and suddenly we can no longer reproduce the exact feature-flag conditions that caused it. Localhost has different flags. That's why we built BlackBox for Flagsmith."
* **Command:**
  ```bash
  node dist/cli/index.js demo
  ```
* **Highlight:** Within 5 seconds, the terminal captures `eur_customer_442`, diffs against baseline, disconnects upstream Flagsmith, replays locally, and reproduces the fatal EU VAT checkout crash.

---

### ⏱️ 0:20 – 0:55 | Snapshot Integrity & Secret Redaction
* **Command:**
  ```bash
  node dist/cli/index.js inspect examples/snapshots/example-incident.json
  ```
* **Narration:**
  > "Here is the frozen snapshot. BlackBox recursively redacts sensitive tokens like `sessionToken` before writing to disk with `0o600` permissions, and computes a canonical SHA-256 checksum so any file tampering or corruption is rejected."

---

### ⏱️ 0:55 – 1:30 | Root-Cause Diffing Against Baseline
* **Command:**
  ```bash
  node dist/cli/index.js diff examples/snapshots/baseline-environment.json examples/snapshots/example-incident.json
  ```
* **Narration:**
  > "Instead of guessing across 50 flags, `blackbox diff` compares the incident snapshot against our healthy baseline. Immediately we see two candidate suspects: `checkout_v2` flipped ON and `legacy_tax_calculator` flipped OFF for an EU enterprise user."

---

### ⏱️ 1:30 – 2:15 | Offline Replay + CI/CD Regression Verification
* **Command:**
  ```bash
  node dist/cli/index.js test examples/snapshots/example-incident.json --strict --run "node --input-type=module -e \"import { Flagsmith } from '@flagsmith/nodejs'; const c = new Flagsmith({ environmentKey: 'replay', apiUrl: process.env.FLAGSMITH_API_URL }); const f = await c.getIdentityFlags('eur_customer_442'); console.log('checkout_v2:', f.isFeatureEnabled('checkout_v2'));\""
  ```
* **Narration:**
  > "Once we fix the bug, we don't throw the snapshot away. `blackbox test --strict` spins up an ephemeral Flagsmith v1 replay server, injects `FLAGSMITH_API_URL`, runs our real `@flagsmith/nodejs` SDK test, and verifies via `/blackbox/audit` that the exact incident identity was actually queried—failing if a test cheats by skipping Flagsmith."

---

### ⏱️ 2:15 – 2:40 | Test Suite & Closing
* **Command:**
  ```bash
  npm test
  ```
* **Narration:**
  > "34 automated unit and mock replay tests pass in under half a second, and self-hosted Docker integration is cleanly separated when a container runtime is present. Capture, Diff, Disconnect, Replay, Reproduce, Fix, Verify—that's BlackBox for Flagsmith."

---

## Backup Plan (If Live Network/Port Issues Occur)
1. If port `8787` is occupied, run `node dist/cli/index.js stop` or pass `--port=8790`.
2. All commands above (`inspect`, `diff`, `test`, `demo`, `npm test`) run 100% offline with zero external network dependencies.
