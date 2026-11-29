# 📦 BlackBox

> **From feature-flag incident to verified regression.**  
> *Deterministic incident capture, offline reproduction, and CI/CD regression verification for Flagsmith*  
> *Track 03 Submission — Toggle Wars: Build on Open Source Flagsmith (WeMakeDevs × Flagsmith)*

```
Capture a feature-flag state.
Freeze it into a verifiable snapshot.
Diff against baseline to identify flipped flags.
Disconnect from the original environment.
Replay the incident locally.
Reproduce the bug.
Fix it.
Verify automatically in CI/CD.
```

**`CAPTURE` ➔ `SNAPSHOT` ➔ `DIFF` ➔ `DISCONNECT` ➔ `REPLAY` ➔ `REPRODUCE` ➔ `FIX` ➔ `VERIFY`**

---

## 🎯 What is BlackBox?

**BlackBox** solves one of the most frustrating problems in modern software engineering: **reproducing production bugs caused by dynamic feature flag configurations.**

When an incident occurs in production, debugging it locally is notoriously difficult because feature flags depend on dynamic identity traits, segment overrides, multivariate weights, and percentage rollouts. A developer running code on `localhost` cannot reproduce the bug because their local environment evaluates completely different flags than the customer experienced.

**BlackBox captures a versioned, tamper-evident snapshot of the Flagsmith evaluation context** (flags, values, traits, and raw protocol payloads) at the point of incident (protected with restrictive `0o600` POSIX file permissions and canonical SHA-256 integrity checksums). It then runs a **deterministic local replay server** that emulates the self-hosted Flagsmith v1 API protocol. 

By setting a single environment variable:
```bash
export FLAGSMITH_API_URL=http://127.0.0.1:8787/api/v1/
```
Your application uses the **real official Flagsmith SDK** to evaluate the frozen snapshot state—requiring **zero application code changes** if your application configures `apiUrl` from environment variables—and reproduces the incident deterministically on `localhost`.

### 💡 The Differentiator: Beyond Static Offline Evaluation

Flagsmith SDKs offer offline mode with static flag defaults so applications can boot without network access. **BlackBox solves the active incident debugging lifecycle**:
- **Capture at the Incident Boundary:** Snapshot the user's evaluated flags and traits with sensitive credentials automatically redacted.
- **Root-Cause Diffing:** Compare the incident against a healthy baseline to isolate flipped flags and trait drift immediately.
- **Independent Replay:** Emulate the Flagsmith v1 REST API locally (`127.0.0.1`) so official Flagsmith SDKs run without network or live server dependencies.
- **Automated Regression Defense:** Lock the incident snapshot into CI/CD using `blackbox test --strict`, which verifies that downstream test suites genuinely query the replay server with zero drift.

---

## 📸 BlackBox in Action

```
CAPTURE ➔ SNAPSHOT ➔ DISCONNECT ➔ REPLAY ➔ REPRODUCE ➔ FIX
```

### 1. Diagnostics & Runtime Verification (`blackbox doctor`)
Validates Node.js runtime, storage engine availability, Flagsmith endpoint reachability, and replay daemon status:
```bash
node dist/cli/index.js doctor
```
```
🔍 BlackBox Diagnostic Doctor

✔ Node.js Runtime: v22.23.1 (Compatible)
✔ Storage Engine: .blackbox/snapshots (Healthy)
✔ Flagsmith Target: http://localhost:8000/api/v1/
ℹ Replay Daemon: Idle (No active replay server)

✔ System check passed with 0 critical issues.
```

### 2. Snapshot Inspection & Integrity (`blackbox inspect`)
Verifies canonical SHA-256 integrity, inspects evaluated flags, and audits sanitized traits:
```bash
node dist/cli/index.js inspect examples/snapshots/example-incident.json
```
```
🔍 Snapshot Inspection: snap_example_checkout_failure

  Schema Version: 1.0.0
  Timestamp:      2026-11-26T00:00:00.000Z
  Description:    Curated Example: European VIP checkout incident with missing VAT configuration
  Environment:    ser.demo...
  Checksum:       d96f5838727aae42842bd2f39c3153ff7067f8366e682a2b4689030da07ae276 (Verified)

  Identity & Traits:
    Identifier: eur_customer_442
    • region: EU
    • tier: enterprise
    • sessionToken: [REDACTED]

  Evaluated Feature Flags:
    FEATURE NAME                STATE         TYPE          VALUE / CONFIG
    ───────────────────────────────────────────────────────────────────────────
    dynamic_pricing             ENABLED       STANDARD      null
    checkout_v2                 ENABLED       STANDARD      null
    legacy_tax_calculator       DISABLED      STANDARD      null
    tier_discount               ENABLED       MULTIVARIATE  {"enterprise":0.25,"pro":0.1}
```

### 3. Incident Reproduction (`blackbox demo`)
Captures production evaluation context, disconnects from upstream Flagsmith, boots local replay, and deterministically reproduces the crash on `localhost`:
```bash
npm run demo
```
```
💥 BUG REPRODUCED DETERMINISTICALLY ON LOCALHOST!
  [Exception] Error: Missing EU VAT configuration for non-legacy tax engine in region 'EU'!
  Root Cause: `checkout_v2` is ON and `legacy_tax_calculator` is OFF, exposing missing VAT remote config.
```

### 4. Local Replay Server (`blackbox replay`)
Emulates the Flagsmith v1 REST protocol on loopback HTTP for official SDKs:
```bash
node dist/cli/index.js replay examples/snapshots/example-incident.json --port=8787
```
```
✔ BlackBox Replay Server running at http://127.0.0.1:8787/api/v1/
  Mode:        identity (eur_customer_442)
  Flags:       4 features loaded
  Endpoints:   /api/v1/flags/, /api/v1/identities/, /api/v1/environment-document/
```

### 5. Automated Test Suite (`npm test`)
40 automated tests covering schema validation, trait redaction, canonical checksums, diffing, audit telemetry, regression runner, protocol fidelity, and daemon safety:
```
======================================================
✔ ALL 40 UNIT & MOCK REPLAY TESTS PASSED (3.88s)
ℹ Real Flagsmith Integration Tests: SKIPPED (Container runtime not detected)
======================================================
```

---

## 🏗️ Architecture

```mermaid
flowchart TD
    subgraph RemoteProd ["1. Remote Flagsmith Environment (Incident)"]
        FS["Flagsmith Self-Hosted Server\n(Flags, Identities, Traits, Segments)"]
    end

    subgraph BlackBoxCapture ["2. Capture & Sanitization Plane"]
        CAP["blackbox capture\n(FlagsmithClient Adapter)"]
        RED["Recursive Redaction Engine\n(Masks tokens, secrets, circular refs)"]
        SCHEMA["Canonical Normalizer & SHA-256 Hasher\n(Data Integrity & Tamper Detection)"]
    end

    subgraph Storage ["3. Local Snapshot Storage"]
        SNAP[("Immutable Snapshot JSON\n0o600 POSIX File Permissions\n.blackbox/snapshots/ or git-committed")]
    end

    subgraph DisconnectBarrier ["🚫 DISCONNECT BARRIER"]
        CUT["Upstream Flagsmith DISCONNECTED\nZero network calls to production required"]
    end

    subgraph LocalReplay ["4. BlackBox Deterministic Replay Server"]
        SRV["blackbox replay\n(HTTP 127.0.0.1:8787/api/v1/)\nEmulates Flagsmith v1 REST Protocol"]
    end

    subgraph LocalApp ["5. Developer Environment"]
        SDK["Official @flagsmith/nodejs SDK\nFLAGSMITH_API_URL=http://127.0.0.1:8787/api/v1/"]
        APP["Local Application Code\n(Zero code changes needed)"]
        BUG["💥 Deterministic Bug Reproduction & Instant Fix Verification"]
    end

    FS -->|HTTP GET /flags/ or /identities/| CAP
    CAP --> RED
    RED --> SCHEMA
    SCHEMA --> SNAP
    SNAP --> CUT
    CUT --> SRV
    SRV <-->|REST API v1| SDK
    SDK --> APP
    APP --> BUG
```

```
                                  [ Production Incident ]
                                             │
                        ┌────────────────────┴────────────────────┐
                        │ User: eur_customer_442                   │
                        │ Traits: { region: "EU", tier: "VIP" }   │
                        │ Flag: checkout_v2 = true                │
                        │ Flag: legacy_tax_calculator = false     │
                        └────────────────────┬────────────────────┘
                                             │
                                             ▼
                                  blackbox capture
                                             │
                        ┌────────────────────┴────────────────────┐
                        │   • Validates against Zod Schema        │
                        │   • Redacts sensitive tokens/passwords  │
                        │   • Computes SHA-256 Checksum           │
                        │   • Writes .blackbox/snapshots/<id>.json│
                        └────────────────────┬────────────────────┘
                                             │
                                             ▼
                                blackbox replay <id>
                                             │
                                             ▼
                        ┌─────────────────────────────────────────┐
                        │    BlackBox Deterministic Replay Engine │
                        │    http://127.0.0.1:8787/api/v1/        │
                        │    (Emulates Flagsmith v1 API Protocol) │
                        └────────────────────┬────────────────────┘
                                             │
                                             ▼
                        ┌─────────────────────────────────────────┐
                        │ Local App using @flagsmith/nodejs SDK   │
                        │ FLAGSMITH_API_URL=http://127.0.0.1:8787 │
                        │                                         │
                        │ 👉 Deterministic Incident Reproduction  │
                        └─────────────────────────────────────────┘
```

---

## 🚀 Quickstart

### 1. Installation & Build

```bash
git clone https://github.com/tejdeepreddy37/flagsmith-blackbox.git
cd flagsmith-blackbox
npm install
npm run build
```

### 2. Run the Automated End-to-End Demo

BlackBox includes an automated demonstration script proving the complete workflow:
```bash
npm run demo
# or
node dist/cli/index.js demo
```

The demo:
1. Boots an upstream Flagsmith backend with an ecommerce incident.
2. Captures an immutable snapshot for user `eur_customer_442` (with sensitive traits automatically redacted).
3. Shuts down the upstream Flagsmith backend completely (proving offline independence).
4. Launches the BlackBox Deterministic Replay Server on `http://127.0.0.1:8787/api/v1/`.
5. Connects a real Node.js application using the official `@flagsmith/nodejs` SDK to the replay server.
6. Reproduces the fatal EU VAT checkout crash deterministically on `localhost`.

---

## 🚀 Real Incident Capture & Reproduction Walkthrough

To use BlackBox during a real production or staging incident on your self-hosted Flagsmith instance:

### Step 1: Initialize Project & Configure Credentials
```bash
# 1. Initialize BlackBox config template in your project root
node dist/cli/index.js init

# 2. Export Flagsmith target and environment key securely (avoid committing secrets!)
export FLAGSMITH_API_URL="http://your-flagsmith-host:8000/api/v1/"
export FLAGSMITH_ENVIRONMENT_KEY="ser.your_environment_key"
```

### Step 2: Validate Target Connectivity
```bash
node dist/cli/index.js doctor
```

### Step 3: Capture Incident Context at the Boundary
```bash
# Capture the exact state experienced by the affected customer (e.g. eur_customer_442)
node dist/cli/index.js capture \
  --identity="eur_customer_442" \
  --desc="Incident #4092: EU VIP checkout tax crash"
```
*Note: Sensitive traits matching regex patterns (`token`, `secret`, `password`, `key`, `auth`) are automatically redacted before disk storage.*

### Step 4: Investigate Drift Against Pre-Incident Baseline
```bash
# Compare against healthy baseline snapshot to identify flipped flags:
node dist/cli/index.js diff examples/snapshots/baseline-environment.json snap_20261129_... --markdown
```

### Step 5: Boot Local Replay Server & Reproduce Bug
```bash
# Start local replay server in foreground (or pass --background for daemon mode):
node dist/cli/index.js replay snap_20261129_... --port=8787

# In your application terminal, point your SDK to localhost (zero remote dependencies!):
export FLAGSMITH_API_URL=http://127.0.0.1:8787/api/v1/
npm run dev # Bug reproduces deterministically on localhost!
```

### Step 6: Lock Down Fix in CI/CD Regression Guard
```bash
# Enforce strict regression verification in CI (fails if zero functional replay hits or drift):
node dist/cli/index.js test snap_20261129_... --strict --run "npm test"
```

---

## 💻 CLI Commands

### `blackbox init`
Initializes a new `blackbox.json` configuration file and creates the `.blackbox/snapshots` directory with `.gitignore` safety rules.

```bash
node dist/cli/index.js init
```

### `blackbox doctor`
Validates Node.js runtime, storage engine accessibility, Flagsmith target connectivity, and active replay server status.

```bash
node dist/cli/index.js doctor
```

### `blackbox capture`
Captures real evaluation context from a configured self-hosted Flagsmith instance:

```bash
# Capture baseline environment flags
node dist/cli/index.js capture --desc="Pre-release baseline"

# Capture specific identity with traits
node dist/cli/index.js capture \
  --identity="user_12345" \
  --traits='{"region":"EU","tier":"enterprise","sessionToken":"secret_val"}' \
  --desc="Incident #4092: Checkout failure"
```

### `blackbox snapshots`
Lists all locally stored snapshots with ID, mode, flag count, and SHA-256 integrity checksum validation.

```bash
node dist/cli/index.js snapshots
```

### `blackbox inspect <snapshot-id or file-path>`
Inspects a snapshot in detail, displaying metadata, verified SHA-256 checksum, sanitized traits, and an evaluated feature flags table. Supports both snapshot IDs and direct file paths:

```bash
# Inspect by ID from local store:
node dist/cli/index.js inspect snap_20261126_095943

# Or inspect a portable committed snapshot file directly:
node dist/cli/index.js inspect examples/snapshots/example-incident.json
```

### `blackbox replay <snapshot-id or file-path>`
Starts the local replay server serving the frozen snapshot state to any official Flagsmith SDK (supports both IDs and direct file paths):

```bash
# Replay by ID:
node dist/cli/index.js replay snap_20261126_095943 --port=8787

# Or replay a portable snapshot file directly:
node dist/cli/index.js replay examples/snapshots/example-incident.json --port=8787
```

### `blackbox diff <snapshotA> <snapshotB>`
Compares two snapshots (e.g. Baseline vs Incident, or User A vs User B) to identify flipped flags, multivariate value changes, trait differences, and observed candidate suspects:

```bash
# Compare pre-incident baseline with incident snapshot:
node dist/cli/index.js diff examples/snapshots/baseline-environment.json examples/snapshots/example-incident.json

# Or generate a GitHub Flavored Markdown table for PR descriptions / post-mortems:
node dist/cli/index.js diff snap_base snap_incident --markdown

# Or export structured JSON for automation:
node dist/cli/index.js diff snap_base snap_incident --json
```

Output:
```
🔍 Snapshot Diff & Root-Cause Analysis

  Base (A):    snap_baseline_production (baseline)
  Target (B):  snap_example_checkout_failure (eur_customer_442)
  Identical:   NO (Context drift detected)

  🚨 Observed Configuration Differences (Candidate Suspects):
    👉 Flag 'checkout_v2' state flipped: DISABLED ➔ ENABLED
    👉 Flag 'legacy_tax_calculator' state flipped: ENABLED ➔ DISABLED

  Feature Flag Delta:
    ~ checkout_v2:
        state:   DISABLED ➔ ENABLED
    ~ legacy_tax_calculator:
        state:   ENABLED ➔ DISABLED
```

### `blackbox test <snapshot> --run "<command>"`
Executes an arbitrary test command against an ephemeral ReplayServer in CI/CD pipelines. Automatically provisions the replay server on an OS-assigned loopback port, injects `FLAGSMITH_API_URL`, verifies the test (with `--strict` enforcing genuine matched replay hits), and cleans up:

```bash
# Run automated strict regression test against frozen incident state:
node dist/cli/index.js test examples/snapshots/example-incident.json --strict --run "node your-test.js"
```

The runner automatically injects the following environment variables into the child process:
* `FLAGSMITH_API_URL`: Directs your SDK to the ephemeral collision-free ReplayServer.
* `FLAGSMITH_ENVIRONMENT_KEY`: Sets `blackbox_replay_key` for SDK initialization.
* `BLACKBOX_REPLAY_ACTIVE`: Set to `'true'` to let your test harness know it is running in replay mode.
* `BLACKBOX_SNAPSHOT_ID`: The ID of the loaded snapshot (e.g. `snap_20261129_...`).
* `BLACKBOX_IDENTITY`: The identity identifier captured in the snapshot (or empty if baseline environment). Dynamic test scripts can read this without hardcoding user identifiers!

### `blackbox stop`
Stops any running background BlackBox replay daemon.

```bash
node dist/cli/index.js stop
```

---

## 🔒 Security & Safety Design

1. **Capture Safety & Upstream Mutation Characteristics:**
   - **Environment Captures:** Use HTTP `GET /api/v1/flags/`, reading current evaluation states without modifying flags.
   - **Identity Capture without Traits (Default & `--read-only`):** Performs HTTP `GET /api/v1/identities/?identifier=...` without sending trait mutation payloads. Note that in Flagsmith's REST protocol, querying an identifier that does not yet exist may cause Flagsmith to register and persist that identity in its backend database.
   - **Identity Capture with Traits:** Passing `--traits` uses HTTP `POST /api/v1/identities/` per Flagsmith's REST API design, which persists those traits upstream.
   - *BlackBox is designed for safe diagnostic evaluation, but should not be described as universally mutation-free given Flagsmith's backend identity auto-registration and trait persistence behaviors.*
2. **Best-Effort Trait Redaction:** Sensitive trait keys matching patterns like `password`, `token`, `secret`, `ssn`, `credit_card`, and `auth` are replaced with `[REDACTED]` prior to snapshot storage. *(If application logic depends on a redacted trait's original value during replay, replay fidelity for that trait is limited.)*
3. **No Secret Key Storage:** Full API keys are never stored inside snapshot JSON files; only non-secret key prefixes are retained for reference, and `ser.*` keys / Bearer tokens are masked in error strings.
4. **SHA-256 Integrity Verification:** Every snapshot includes a SHA-256 checksum computed over the canonical evaluation payload to detect accidental corruption or manual edits. *(Note: This is an integrity checksum, not an asymmetric PKI/PGP signature.)*
5. **Loopback-Only Replay by Default:** The replay server binds strictly to `127.0.0.1` by default and enforces a 1MB request body limit (`HTTP 413`).

---

## 🐳 Self-Hosted Flagsmith Setup

A pre-configured `docker-compose.yml` is included in this repository to run self-hosted Flagsmith:

```bash
# Start self-hosted Flagsmith and PostgreSQL
docker compose up -d

# Verify Flagsmith is live at http://localhost:8000
curl http://localhost:8000/health

# Run the real Flagsmith live integration suite (7 verified steps)
export FLAGSMITH_REAL_API_URL="http://localhost:8000/api/v1/"
export FLAGSMITH_REAL_ENVIRONMENT_KEY="<your_environment_key>"
npm run test:integration
```

---

## 🧪 Test Suite

Run the comprehensive automated test suite (verifying schema validation, checksum verification, trait redaction, mock backend capture, SDK replay compatibility, and incident reproduction):

```bash
npm test
```

Default run (offline, unit and mock suites):
```
======================================================
✔ ALL 49 UNIT & MOCK REPLAY TESTS PASSED (4.27s)
ℹ Real Flagsmith Integration Tests: SKIPPED (No live Flagsmith instance responding at http://localhost:8000/api/v1/)
======================================================
```

With real self-hosted Flagsmith container running (`docker compose up -d`):
```bash
export FLAGSMITH_REAL_API_URL="http://localhost:8000/api/v1/"
export FLAGSMITH_REAL_ENVIRONMENT_KEY="<your_environment_key>"
npm run test:integration
```
```
======================================================
✔ ALL 49 UNIT & MOCK REPLAY TESTS PASSED (5.35s)
✔ Real Flagsmith Integration Tests: 7 PASSED
======================================================
```

---

## 📡 Flagsmith Protocol Compatibility Matrix

BlackBox emulates the client-facing Flagsmith v1 REST protocol so official SDKs can evaluate replayed states without modification:

| Endpoint | Method | Status | Notes |
| :--- | :---: | :---: | :--- |
| `GET /api/v1/flags/` | `GET` | ✅ Supported | Returns full environment flag list with boolean states and values |
| `GET /api/v1/identities/?identifier=...` | `GET` | ✅ Supported | Returns evaluated flags and traits for the requested identity |
| `POST /api/v1/identities/` | `POST` | ✅ Supported | Merges client-supplied traits with snapshot traits and evaluates flags |
| `GET /api/v1/environment-document/` | `GET` | ✅ Supported | Serves full engine document for SDKs with `enableLocalEvaluation: true` |
| `GET /blackbox/audit` | `GET` | ✅ Built-in | Live telemetry endpoint reporting total, matched, and drifted requests |
| `GET /blackbox/snapshot` | `GET` | ✅ Built-in | Returns the frozen snapshot metadata and evaluation payload |
| `GET /health` | `GET` | ✅ Built-in | Server liveness probe returning status, PID, and loaded snapshot ID |
| `POST /api/v1/analytics/flags/` | `POST` | ✅ Supported | SDK flag analytics telemetry is cleanly absorbed with HTTP 200 without context drift |
| `/api/v1/projects/`, `/organisations/` | Any | ❌ Unsupported | Administrative / dashboard endpoints are not emulated |
| `POST /api/v1/traits/delete` | `POST` | ❌ Unsupported | Identity trait deletion is outside incident replay scope |

---

## 🤖 CI/CD Integration (GitHub Actions)

BlackBox is designed for turnkey CI integration. A sample workflow is included at [`.github/workflows/regression-replay.yml`](.github/workflows/regression-replay.yml):

```yaml
name: Regression Guard
on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: npm ci && npm run build
      - name: Strict Feature-Flag Regression Guard
        run: node dist/cli/index.js test examples/snapshots/example-incident.json --strict -r "npm test"
```

---

## ⚠️ Known Limitations & Scope

* **SDK Protocol Compatibility:** Verified against both real self-hosted Flagsmith instances (Docker Desktop / Docker Compose) and local replay server using the official `@flagsmith/nodejs` SDK (`/api/v1/flags/` and `/api/v1/identities/`). Real integration suite is automated in `tests/integration/real-flagsmith.test.ts`.
* **Server-Side Engine Local Evaluation:** Snapshots capture the evaluated output state; replaying server-side local evaluation documents (`/api/v1/environment-document/`) for offline SDKs is supported via raw environment payload caching.
* **Redacted Traits vs. Replay Fidelity:** Redacted traits are replaced with `[REDACTED]` before disk persistence; applications that read those specific redacted trait values at runtime will receive `[REDACTED]`.
* **Database State:** BlackBox captures the feature-flag state plane; it does not snapshot external database state (e.g., PostgreSQL table rows).

---

## 📄 License

Apache-2.0. Built for WeMakeDevs × Flagsmith Hackathon (Track 03).
