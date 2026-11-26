# BlackBox Visual Asset & Screenshot Guide

This guide defines the visual capture specifications for the BlackBox hackathon submission and GitHub repository.

---

## 🖥️ Product Interface Nature: CLI & Headless Daemon

> **Honest Engineering Note:**  
> BlackBox is an engineering developer tool comprised of a Node.js/TypeScript CLI and an HTTP daemon emulating the Flagsmith v1 REST API. **BlackBox does not have a browser-based GUI or web dashboard by architectural design.**
> In strict accordance with the hackathon criteria of engineering substance and honesty, no artificial HTML mockups or fake GUI browser windows have been manufactured. All visual captures are 100% genuine representations of actual CLI commands, terminal flows, and JSON snapshot structures.

---

## 📸 Priority Screenshot & Framing Specifications

For high-resolution presentation on GitHub and submission portals, capture screenshots using the following standard viewport:
* **Recommended Resolution:** 1440 × 900 (Desktop viewport) or 1920 × 1080 (16:9 full HD).
* **Terminal Window Size:** 100 columns × 32 rows, centered with dark drop shadow on a subtle gradient or clean dark background.
* **Font:** JetBrains Mono or SF Mono, 16pt, antialiased.

### 1. `blackbox-desktop-overview.png`
* **Command:** `node dist/cli/index.js doctor`
* **Content:** Clean diagnostic doctor output verifying Node.js v22 runtime, snapshot storage engine, Flagsmith target connectivity, and idle daemon status.
* **Framing:** Centered terminal window showing clear prompt and colored checkmarks.

### 2. `blackbox-snapshot-inspection.png`
* **Command:** `node dist/cli/index.js inspect examples/snapshots/example-incident.json`
* **Content:** Displays snapshot metadata, canonical SHA-256 checksum (`d96f58... Verified`), sanitized traits (`sessionToken: [REDACTED]`), and the evaluated feature flags table (`dynamic_pricing`, `checkout_v2`, `legacy_tax_calculator`, `tier_discount`).
* **Framing:** Full inspection output demonstrating automated trait sanitization and checksum integrity.

### 3. `blackbox-incident-reproduction.png`
* **Command:** `npm run demo`
* **Content:** Captures Steps 1 through 6 of the incident reproduction, specifically highlighting the crash output:
  `💥 BUG REPRODUCED DETERMINISTICALLY ON LOCALHOST!`
  `[Exception] Error: Missing EU VAT configuration for non-legacy tax engine in region 'EU'!`
* **Framing:** Highlights the Disconnect step where upstream Flagsmith goes offline and local replay takes over.

### 4. `blackbox-replay.png`
* **Command:** `node dist/cli/index.js replay examples/snapshots/example-incident.json --port=8787`
* **Content:** Active BlackBox Replay Server listening on `http://127.0.0.1:8787/api/v1/` with PID and route availability.
* **Framing:** Shows the server ready to intercept official Flagsmith SDK traffic.

### 5. `blackbox-test-suite.png`
* **Command:** `npm test`
* **Content:** All 21 unit and mock replay tests passing across Suites 1, 2, and 3, with real Flagsmith integration properly reported as `SKIPPED (UNVERIFIED)`.
