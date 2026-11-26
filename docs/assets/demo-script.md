# BlackBox — Hackathon Video Demo Script (2:30 - 3:00)

**Track 03:** Build on Open Source Flagsmith  
**Core Workflow:** `CAPTURE` ➔ `SNAPSHOT` ➔ `DISCONNECT` ➔ `REPLAY` ➔ `REPRODUCE` ➔ `FIX`

---

## Recording Guidelines
* **Terminal Dimensions:** 100 columns × 30 rows (or 1440 × 900 desktop viewport with centered terminal window).
* **Font:** JetBrains Mono, Fira Code, or SF Mono at 16pt–18pt.
* **Theme:** High-contrast dark theme (e.g., Dracula or Tokyo Night).
* **Prompt:** Clean, concise prompt (e.g. `➜ blackbox git:(main)`).

---

## Timed Script & Narration Walkthrough

### ⏱️ 0:00 – 0:20 | The Problem
* **Visual:** Speaker introduction / Split screen showing production bug report or terminal.
* **Narration:**
  > "Feature flags make continuous delivery safe, but when an incident strikes in production, reproducing that bug locally is notoriously difficult. A customer’s failure often depends on an intricate combination of user traits, multivariate weights, and dynamic remote config. When you try to debug it on localhost, your local environment evaluates completely different flags. Worse, once production flags change, the incident context is lost forever."

---

### ⏱️ 0:20 – 0:40 | Introducing BlackBox
* **Action:** Run `blackbox doctor`
  ```bash
  node dist/cli/index.js doctor
  ```
* **Visual:** Terminal displays system health, runtime compatibility, storage directories, and Flagsmith connectivity diagnostics.
* **Narration:**
  > "Meet BlackBox: a developer toolkit for self-hosted Flagsmith that captures the exact feature-flag state from an incident, freezes it into an immutable snapshot, and replays it locally on localhost so you can reproduce and fix the bug deterministically—without touching production."

---

### ⏱️ 0:40 – 1:15 | The Incident & Automated Lifecycle Demo
* **Action:** Run the automated end-to-end incident demo:
  ```bash
  npm run demo
  ```
* **Visual:** Terminal steps through:
  1. Booting upstream Flagsmith backend.
  2. Capturing user `eur_customer_442`.
  3. Disconnecting upstream Flagsmith.
  4. Booting Replay Server on port 8787.
  5. Connecting Node.js application using official `@flagsmith/nodejs` SDK.
  6. Fatal Checkout crash reproduced on localhost!
* **Narration:**
  > "Let's watch this in action with our checkout demo. An international enterprise customer in Europe experiences a fatal crash at checkout. Look at the terminal: BlackBox captures their evaluation state directly from Flagsmith, redacts their sensitive session tokens, and then completely disconnects from upstream Flagsmith. The remote server is now completely offline.
  >
  > Next, BlackBox spins up its local replay server on port 8787. Our application connects using the standard official Flagsmith Node.js SDK with zero code changes—and boom! The exact production exception is reproduced on localhost: 'Missing EU VAT configuration for non-legacy tax engine'!"

---

### ⏱️ 1:15 – 1:45 | Snapshot Inspection & Integrity
* **Action:** Inspect the captured incident snapshot:
  ```bash
  node dist/cli/index.js inspect examples/snapshots/example-incident.json
  ```
* **Visual:** Clean table showing metadata, verified SHA-256 checksum, sanitized traits (`sessionToken: [REDACTED]`), and evaluated flags (`checkout_v2: ENABLED`, `legacy_tax_calculator: DISABLED`, missing VAT config).
* **Narration:**
  > "Every BlackBox snapshot is immutable and verifiable. Notice the SHA-256 canonical checksum: if a snapshot is corrupted or tampered with, BlackBox rejects it. Notice also that sensitive credentials like session tokens and API keys are automatically redacted recursively prior to storage, while application traits like user region and tier are preserved for accurate evaluation."

---

### ⏱️ 1:45 – 2:15 | Standalone Offline Replay & Protocol Fidelity
* **Action:** Launch the standalone replay server with the example incident snapshot:
  ```bash
  node dist/cli/index.js replay examples/snapshots/example-incident.json --port=8787
  ```
* **Visual:** Terminal shows BlackBox Replay Server active on `http://127.0.0.1:8787/api/v1/`, emulating `/flags/`, `/identities/`, and `/environment-document/`.
* **Narration:**
  > "Because BlackBox faithfully emulates the Flagsmith v1 REST protocol, any SDK or service pointing its API URL to localhost:8787 gets the exact production feature flags. You can share snapshots across your team, attach them to Jira or GitHub issues, or check them into your repository for reproducible regression testing."

---

### ⏱️ 2:15 – 2:40 | The Bug Fix & Verification
* **Visual:** Show the resolved code in `examples/demo-app/checkout-service.ts` or terminal showing the bug fixed output:
  ```
  ✔ Verifying bug resolution against replayed state...
  Checkout successful! Total: $180 ($200 - $50 enterprise discount + $30 VAT)
  ```
* **Narration:**
  > "Now that we have reproduced the exact failure deterministically on our laptop, we add the missing EU VAT tax fallback. We re-run the checkout against our local replay server—and it succeeds! Total is calculated with the enterprise tier discount and VAT applied. We fixed a production incident without needing access to production or waiting for flags to be toggled."

---

### ⏱️ 2:40 – 3:00 | Summary & Closing
* **Visual:** Terminal displaying the test suite summary:
  ```bash
  npm test
  ```
  Output: `✔ ALL 21 UNIT & MOCK REPLAY TESTS PASSED (0.10s)`
* **Narration:**
  > "BlackBox provides a complete, verifiable workflow: Capture, Snapshot, Disconnect, Replay, Reproduce, and Fix. Built on self-hosted Flagsmith with 21 automated tests, strict trait redaction, and protocol fidelity. Thank you!"
