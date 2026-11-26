# 📦 BlackBox

> **Deterministic Feature-Flag Incident Capture & Local Replay Toolkit for Self-Hosted Flagsmith**  
> *Track 03 Submission — Toggle Wars: Flagsmith Experimentation Hackathon (WeMakeDevs × Flagsmith)*

```
Capture a feature-flag state.
Freeze it into a verifiable snapshot.
Disconnect from the original environment.
Replay the incident locally.
Reproduce the bug.
Fix it.
```

**`CAPTURE` ➔ `SNAPSHOT` ➔ `DISCONNECT` ➔ `REPLAY` ➔ `REPRODUCE` ➔ `FIX`**

---

## 🎯 What is BlackBox?

**BlackBox** solves one of the most frustrating problems in modern software engineering: **reproducing production bugs caused by dynamic feature flag configurations.**

When an incident occurs in production, debugging it locally is notoriously difficult because feature flags depend on dynamic identity traits, segment overrides, multivariate weights, and percentage rollouts. A developer running code on `localhost` cannot reproduce the bug because their local environment evaluates completely different flags than the customer experienced.

**BlackBox captures an immutable, cryptographically verified snapshot of the exact Flagsmith evaluation context** (flags, values, traits, and raw protocol payloads) at the point of incident. It then runs a **deterministic local replay server** that emulates the self-hosted Flagsmith v1 API protocol. 

By setting a single environment variable:
```bash
export FLAGSMITH_API_URL=http://127.0.0.1:8787/api/v1/
```
Your application uses the **real official Flagsmith SDK** to evaluate the frozen snapshot state—requiring **zero code changes**—and reproduces the incident deterministically on `localhost`.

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
                        │ 👉 100% Deterministic Bug Reproduction  │
                        └─────────────────────────────────────────┘
```

---

## 🚀 Quickstart

### 1. Installation & Build

```bash
git clone https://github.com/flagsmith-blackbox/blackbox.git
cd blackbox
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
Lists all locally stored snapshots with ID, mode, flag count, and cryptographic integrity validation.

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

### `blackbox stop`
Stops any running background BlackBox replay daemon.

```bash
node dist/cli/index.js stop
```

---

## 🔒 Security & Safety Guarantees

1. **Never Mutates Production:** BlackBox is strictly a read-only capture and local replay tool. It never writes to or alters remote Flagsmith environments.
2. **Automated Trait Redaction:** Sensitive trait keys matching patterns like `password`, `token`, `secret`, `ssn`, `credit_card`, and `auth` are replaced with `[REDACTED]` prior to snapshot storage.
3. **No Secret Key Storage:** Full API keys are never stored inside snapshot JSON files; only non-secret key prefixes are retained for reference.
4. **Cryptographic Integrity:** Every snapshot includes an immutable SHA-256 checksum computed over the canonical evaluation payload. Tampered snapshots are automatically rejected by `validateSnapshot()`.

---

## 🐳 Self-Hosted Flagsmith Setup

A pre-configured `docker-compose.yml` is included in this repository to run self-hosted Flagsmith:

```bash
# Start self-hosted Flagsmith and PostgreSQL
docker compose up -d

# Verify Flagsmith is live at http://localhost:8000
curl http://localhost:8000/health
```

---

## 🧪 Test Suite

Run the comprehensive automated test suite (verifying schema validation, checksum verification, trait redaction, mock backend capture, SDK replay compatibility, and incident reproduction):

```bash
npm test
```

Result:
```
======================================================
✔ ALL 21 UNIT & MOCK REPLAY TESTS PASSED (0.10s)
ℹ Real Flagsmith Integration Tests: SKIPPED (No live Flagsmith instance responding at http://localhost:8000/api/v1/)
======================================================
```

---

## ⚠️ Known Limitations & Future Roadmap

* **SDK Protocol Compatibility:** Tested and verified against the official Flagsmith v1 REST protocol (`/api/v1/flags/` and `/api/v1/identities/`) using `@flagsmith/nodejs`. Other SDKs (Python, Go, Java) supporting custom `apiUrl` parameters are structurally compatible with the same endpoint schema.
* **Server-Side Engine Local Evaluation:** Snapshots capture the evaluated output state; replaying server-side local evaluation documents (`/api/v1/environment-document/`) for offline SDKs is supported via raw environment payload caching.
* **Database State:** BlackBox captures the feature-flag state plane; it does not snapshot external database state (e.g., PostgreSQL table rows).

---

## 📄 License

Apache-2.0. Built for WeMakeDevs × Flagsmith Hackathon (Track 03).
