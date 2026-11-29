# BlackBox — 180-Second Judge Demo Script

**Track 03:** Build on Open Source Flagsmith  
**Tagline:** From feature-flag incident to verified regression.  
**Core Workflow:** `CAPTURE` ➔ `SNAPSHOT` ➔ `DIFF` ➔ `DISCONNECT` ➔ `REPLAY` ➔ `REPRODUCE` ➔ `FIX` ➔ `VERIFY`

---

## 🎬 Timed Demonstration Sequence (180 Seconds)

### ⏱️ 0:00 – 0:15 | The Hook: The Broken Production Checkout
* **Action:** Display checkout error message in terminal or application log.
* **Opening Narration:**
  > "A feature-flag rollout broke checkout for one customer. The rollout has since changed. Can we reproduce the incident without the original environment?"

---

### ⏱️ 0:15 – 0:35 | The Flagsmith Context
* **Action:** Show Flagsmith environment endpoint or diagnostic doctor output.
* **Command:**
  ```bash
  node dist/cli/index.js doctor
  ```
* **Narration:**
  > "In Flagsmith, dynamic multivariate flags, percentage rollouts, and identity traits vary per user. Customer `eur_customer_442` received flags that crashed their session, but developer localhost has standard baseline flags."

---

### ⏱️ 0:35 – 0:55 | Capture & Redact
* **Action:** Inspect the captured incident snapshot.
* **Command:**
  ```bash
  node dist/cli/index.js inspect examples/snapshots/example-incident.json
  ```
* **Narration:**
  > "`blackbox capture` freezes the exact evaluation state into a canonical snapshot. Notice sensitive credentials like `sessionToken` are recursively redacted with `[REDACTED]`, and a SHA-256 integrity checksum is generated."

---

### ⏱️ 0:55 – 1:15 | Root-Cause Diffing
* **Action:** Run `blackbox diff` between baseline and incident snapshot.
* **Command:**
  ```bash
  node dist/cli/index.js diff examples/snapshots/baseline-environment.json examples/snapshots/example-incident.json
  ```
* **Narration:**
  > "Instead of inspecting 50 flags manually, `blackbox diff` compares the incident with baseline: `checkout_v2` flipped ON and `legacy_tax_calculator` flipped OFF. Those two flags are our prime suspects."

---

### ⏱️ 1:15 – 1:30 | Disconnect from Upstream Flagsmith
* **Action:** Show upstream Flagsmith being completely disconnected or offline.
* **Narration:**
  > "Now we disconnect from Flagsmith completely. The upstream server is offline. We have zero remote network dependencies."

---

### ⏱️ 1:30 – 2:00 | Offline Replay & Deterministic Failure Reproduction
* **Action:** Boot BlackBox Replay Server on `127.0.0.1:8787` and run the real application using the official `@flagsmith/nodejs` SDK.
* **Command:**
  ```bash
  node dist/cli/index.js demo
  ```
* **Narration:**
  > "By pointing `FLAGSMITH_API_URL` to BlackBox on localhost, the official Flagsmith SDK queries our local replay server. The fatal error reproduces deterministically: Missing EU VAT configuration for non-legacy tax engine in region EU."

---

### ⏱️ 2:00 – 2:25 | The Minimal Application Fix
* **Action:** Show the code fix in `examples/demo-app/checkout-service.ts` (adding EU VAT rate fallback for non-legacy calculator).
* **Narration:**
  > "We apply the fix: adding a 20% EU VAT default fallback when `legacy_tax_calculator` is disabled."

---

### ⏱️ 2:25 – 2:45 | Strict Regression Test (Failure ➔ Fix ➔ Green)
* **Action:** Run `blackbox test` in strict mode to verify resolution against replayed incident state.
* **Command:**
  ```bash
  node dist/cli/index.js test examples/snapshots/example-incident.json --strict --run "node --input-type=module -e \"import { Flagsmith } from '@flagsmith/nodejs'; const c = new Flagsmith({ environmentKey: 'replay', apiUrl: process.env.FLAGSMITH_API_URL }); const f = await c.getIdentityFlags('eur_customer_442'); if (!f.isFeatureEnabled('checkout_v2')) process.exit(1);\""
  ```
* **Narration:**
  > "`blackbox test --strict` provisions an ephemeral replay server, runs our regression command, and verifies via `/blackbox/audit` that the exact incident identity was queried with zero drift. The bug is verified fixed."

---

### ⏱️ 2:45 – 3:00 | Closing & Impact
* **Narration:**
  > "BlackBox doesn't just help you inspect yesterday's feature-flag incident. It turns that incident into tomorrow's regression test."

---

## 🛠️ Backup Plan (If Live Network/Port Issues Occur)
1. If port `8787` is occupied, run `node dist/cli/index.js stop` or pass `--port=8790`.
2. All commands above (`inspect`, `diff`, `test`, `demo`, `npm test`) run offline with zero external network dependencies.
