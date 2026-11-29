import http from 'node:http';
import type { BlackBoxSnapshot } from '../core/types.js';
import { ReplayAuditTracker, type ReplayAuditSummary } from '../investigation/audit.js';

export interface ReplayServerOptions {
  snapshot: BlackBoxSnapshot;
  port?: number;
  host?: string;
  silent?: boolean;
}

export interface ReplayServerStatus {
  running: boolean;
  pid: number;
  port: number;
  host: string;
  snapshotId: string;
  mode: 'environment' | 'identity';
  capturedIdentity?: string;
  uptimeSeconds: number;
  requestCount: number;
  lastRequestTime?: string;
  auditSummary?: ReplayAuditSummary;
}

/**
 * Deterministic Local Replay Server for Flagsmith.
 * Emulates the Flagsmith v1 API protocol to serve frozen snapshot state to any official SDK.
 */
export class ReplayServer {
  private snapshot: BlackBoxSnapshot;
  private port: number;
  private host: string;
  private silent: boolean;
  private server: http.Server | null = null;
  private startTime: number = 0;
  private requestCount: number = 0;
  private lastRequestTime?: string;
  private auditTracker: ReplayAuditTracker = new ReplayAuditTracker();

  constructor(options: ReplayServerOptions) {
    this.snapshot = options.snapshot;
    this.port = options.port ?? 8787;
    this.host = options.host ?? '127.0.0.1';
    this.silent = options.silent ?? false;
  }

  getAuditTracker(): ReplayAuditTracker {
    return this.auditTracker;
  }

  /**
   * Normalizes flags to conform to standard Flagsmith environment format:
   * [{ id, feature: { id, name, type }, enabled, feature_state_value }]
   */
  private getStandardRawFlags(): any[] {
    if (Array.isArray(this.snapshot.evaluation.rawFlags) && this.snapshot.evaluation.rawFlags.length > 0) {
      // Ensure each raw flag has standard structure
      return this.snapshot.evaluation.rawFlags.map((item, idx) => {
        const id = item.id || item.feature?.id || idx + 1;
        const name = item.feature?.name || item.feature_name || (typeof item.feature === 'string' ? item.feature : 'unknown');
        const type = item.feature?.type || 'STANDARD';
        return {
          id,
          feature: { id, name, type },
          feature_state_value: item.feature_state_value ?? item.value ?? null,
          enabled: Boolean(item.enabled),
          variant: item.variant || null,
          reason: item.reason || 'REPLAY_SNAPSHOT',
        };
      });
    }

    return this.snapshot.evaluation.flags.map((f, index) => ({
      id: f.id || index + 1,
      feature: {
        id: f.id || index + 1,
        name: f.name,
        type: f.type || 'STANDARD',
      },
      feature_state_value: f.value ?? null,
      enabled: f.enabled,
      variant: f.variant || null,
      reason: f.reason || 'REPLAY_SNAPSHOT',
    }));
  }

  /**
   * Starts the HTTP server with port-in-use safety checks.
   */
  async start(): Promise<{ port: number; host: string; url: string }> {
    if (this.server) {
      return { port: this.port, host: this.host, url: `http://${this.host}:${this.port}/api/v1/` };
    }

    return new Promise((resolve, reject) => {
      this.startTime = Date.now();
      this.server = http.createServer((req, res) => this.handleRequest(req, res));

      this.server.on('error', (err: any) => {
        if (err.code === 'EADDRINUSE') {
          reject(
            new Error(
              `Port ${this.port} is already in use by another process. Run with --port <other-port> or run 'blackbox stop' to stop any active daemon.`
            )
          );
        } else {
          reject(err);
        }
      });

      this.server.listen(this.port, this.host, () => {
        const addr = this.server?.address();
        if (addr && typeof addr === 'object' && addr.port) {
          this.port = addr.port;
        }
        if (!this.silent) {
          console.log(`[BlackBox Replay] Serving snapshot '${this.snapshot.id}' at http://${this.host}:${this.port}/api/v1/`);
        }
        resolve({
          port: this.port,
          host: this.host,
          url: `http://${this.host}:${this.port}/api/v1/`,
        });
      });
    });
  }

  /**
   * Stops the HTTP server cleanly, closing keep-alive connections immediately.
   */
  async stop(): Promise<void> {
    if (!this.server) return;

    return new Promise((resolve) => {
      this.server?.closeAllConnections?.();
      this.server?.close(() => {
        this.server = null;
        resolve();
      });
    });
  }

  getStatus(): ReplayServerStatus {
    return {
      running: this.server !== null,
      pid: process.pid,
      port: this.port,
      host: this.host,
      snapshotId: this.snapshot.id,
      mode: this.snapshot.evaluation.mode,
      capturedIdentity: this.snapshot.evaluation.identity?.identifier,
      uptimeSeconds: this.startTime ? Math.floor((Date.now() - this.startTime) / 1000) : 0,
      requestCount: this.requestCount,
      lastRequestTime: this.lastRequestTime,
      auditSummary: this.auditTracker.getSummary(this.snapshot.evaluation.identity?.identifier),
    };
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.requestCount++;
    this.lastRequestTime = new Date().toISOString();

    const url = new URL(req.url || '/', `http://${this.host}:${this.port}`);
    const pathname = url.pathname;

    // Standard BlackBox CORS and tracking headers
    res.setHeader('X-BlackBox-Replay', 'true');
    res.setHeader('X-BlackBox-Snapshot-Id', this.snapshot.id);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Environment-Key, Authorization, Accept');

    // Handle pre-flight CORS requests
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Diagnostic & Health Endpoints
    if (pathname === '/blackbox/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(this.getStatus(), null, 2));
      return;
    }

    if (pathname === '/blackbox/audit') {
      const summary = this.auditTracker.getSummary(this.snapshot.evaluation.identity?.identifier);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(summary, null, 2));
      return;
    }

    if (pathname === '/blackbox/snapshot') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(this.snapshot, null, 2));
      return;
    }

    if (pathname === '/' || pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: 'flagsmith-blackbox-replay', snapshot: this.snapshot.id, pid: process.pid }));
      return;
    }

    // 1. Endpoint: GET /api/v1/flags/ (or /flags/)
    if (
      pathname === '/api/v1/flags/' ||
      pathname === '/flags/' ||
      pathname === '/api/v1/flags' ||
      pathname === '/flags'
    ) {
      const rawFlags = this.getStandardRawFlags();
      const modeMatches = this.snapshot.evaluation.mode === 'environment';
      this.auditTracker.record({
        method: req.method || 'GET',
        path: pathname,
        category: 'functional',
        identityMatched: modeMatches,
        traitsProvided: [],
        responseStatus: 200,
        driftWarning: !modeMatches
          ? `Mode drift: environment endpoint '${pathname}' queried against identity-scoped snapshot '${this.snapshot.evaluation.identity?.identifier || 'unknown'}'`
          : undefined,
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(rawFlags));
      return;
    }

    // 2. Endpoint: POST or GET /api/v1/identities/ (or /identities/)
    if (
      pathname === '/api/v1/identities/' ||
      pathname === '/identities/' ||
      pathname === '/api/v1/identities' ||
      pathname === '/identities'
    ) {
      const rawFlags = this.getStandardRawFlags();
      const capturedIdentity = this.snapshot.evaluation.identity;

      if (req.method === 'POST') {
        const MAX_BODY_BYTES = 1024 * 1024; // 1MB limit to prevent memory exhaustion
        let body = '';
        let aborted = false;

        req.on('data', (chunk) => {
          if (aborted) return;
          body += chunk;
          if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
            aborted = true;
            this.auditTracker.record({
              method: 'POST',
              path: pathname,
              identityMatched: false,
              traitsProvided: [],
              responseStatus: 413,
              driftWarning: 'Request payload exceeded 1MB safety limit',
            });
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ detail: 'Payload too large (max 1MB)' }));
            req.destroy();
          }
        });

        req.on('end', () => {
          if (aborted) return;
          let requestedIdentifier = capturedIdentity?.identifier || 'replayed_user';
          let inputTraits: Record<string, any> = {};

          if (body) {
            try {
              const parsed = JSON.parse(body);
              if (parsed.identifier) {
                requestedIdentifier = parsed.identifier;
              }
              if (Array.isArray(parsed.traits)) {
                for (const t of parsed.traits) {
                  if (t && t.trait_key) inputTraits[t.trait_key] = t.trait_value;
                }
              }
            } catch {
              this.auditTracker.record({
                method: 'POST',
                path: pathname,
                requestedIdentifier,
                identityMatched: false,
                traitsProvided: [],
                responseStatus: 400,
                driftWarning: 'Malformed JSON payload in request body',
              });
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ detail: 'Malformed JSON payload in request body' }));
              return;
            }
          }

          // Check if requested identity matches captured identity
          const isCapturedIdentity = Boolean(capturedIdentity && requestedIdentifier === capturedIdentity.identifier);
          res.setHeader('X-BlackBox-Identity-Match', isCapturedIdentity ? 'true' : 'false');

          this.auditTracker.record({
            method: 'POST',
            path: pathname,
            requestedIdentifier,
            identityMatched: isCapturedIdentity,
            traitsProvided: Object.keys(inputTraits),
            responseStatus: 200,
            driftWarning: !isCapturedIdentity
              ? `Identity drift: requested '${requestedIdentifier}' but snapshot captured '${capturedIdentity?.identifier || 'none'}'`
              : undefined,
          });

          // If captured identity matches, serve captured traits merged with inputs; otherwise serve inputs
          const effectiveTraits = (isCapturedIdentity && capturedIdentity)
            ? { ...capturedIdentity.traits, ...inputTraits }
            : inputTraits;

          const traitsArray = Object.entries(effectiveTraits).map(([k, v]) => ({
            trait_key: k,
            trait_value: v,
          }));

          const responsePayload = {
            identifier: requestedIdentifier,
            flags: rawFlags,
            traits: traitsArray,
          };

          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(responsePayload));
        });
        return;
      }

      // GET with query string
      const requestedIdentifier = url.searchParams.get('identifier') || capturedIdentity?.identifier || 'replayed_user';
      const isCapturedIdentity = Boolean(capturedIdentity && requestedIdentifier === capturedIdentity.identifier);
      res.setHeader('X-BlackBox-Identity-Match', isCapturedIdentity ? 'true' : 'false');

      this.auditTracker.record({
        method: 'GET',
        path: pathname,
        requestedIdentifier,
        identityMatched: isCapturedIdentity,
        traitsProvided: [],
        responseStatus: 200,
        driftWarning: !isCapturedIdentity
          ? `Identity drift: requested '${requestedIdentifier}' but snapshot captured '${capturedIdentity?.identifier || 'none'}'`
          : undefined,
      });

      const traitsArray = (isCapturedIdentity && capturedIdentity && capturedIdentity.traits)
        ? Object.entries(capturedIdentity.traits).map(([k, v]) => ({
            trait_key: k,
            trait_value: v,
          }))
        : [];

      const responsePayload = {
        identifier: requestedIdentifier,
        flags: rawFlags,
        traits: traitsArray,
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(responsePayload));
      return;
    }

    // 3. Endpoint: GET /api/v1/environment-document/ (For SDKs in local evaluation mode)
    if (
      pathname === '/api/v1/environment-document/' ||
      pathname === '/environment-document/' ||
      pathname === '/api/v1/environment-document' ||
      pathname === '/environment-document'
    ) {
      const rawFlags = this.getStandardRawFlags().map((f, idx) => ({
        ...f,
        django_id: f.django_id ?? f.id ?? idx + 1,
        featurestate_uuid: f.featurestate_uuid ?? `00000000-0000-0000-0000-${String(idx + 1).padStart(12, '0')}`,
        multivariate_feature_state_values: f.multivariate_feature_state_values ?? [],
      }));
      const modeMatches = this.snapshot.evaluation.mode === 'environment';
      this.auditTracker.record({
        method: req.method || 'GET',
        path: pathname,
        category: 'document',
        identityMatched: modeMatches,
        traitsProvided: [],
        responseStatus: 200,
        driftWarning: !modeMatches
          ? `Mode drift: environment endpoint '${pathname}' queried against identity-scoped snapshot '${this.snapshot.evaluation.identity?.identifier || 'unknown'}'`
          : undefined,
      });

      const capturedIdentity = this.snapshot.evaluation.identity;
      const identityOverrides =
        this.snapshot.evaluation.mode === 'identity' && capturedIdentity
          ? [
              {
                identifier: capturedIdentity.identifier,
                environment_api_key: this.snapshot.environment.keyPrefix,
                created_date: this.snapshot.createdAt,
                identity_uuid: '00000000-0000-0000-0000-000000000001',
                django_id: 1,
                identity_traits: Object.entries(capturedIdentity.traits || {}).map(([k, v]) => ({
                  trait_key: k,
                  trait_value: v,
                })),
                identity_features: rawFlags,
              },
            ]
          : [];

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 1,
          name: 'blackbox-replayed-environment',
          api_key: this.snapshot.environment.keyPrefix,
          feature_states: rawFlags,
          identity_overrides: identityOverrides,
          project: {
            id: 1,
            name: 'blackbox-replayed-project',
            hide_disabled_flags: false,
            segments: [],
            organisation: {
              id: 1,
              name: 'blackbox-replayed-org',
              feature_analytics: false,
              stop_serving_flags: false,
              persist_trait_data: true,
            },
          },
        })
      );
      return;
    }

    // 4. Endpoint: POST /api/v1/analytics/flags/ (Absorb SDK evaluation analytics)
    if (
      pathname === '/api/v1/analytics/flags/' ||
      pathname === '/analytics/flags/' ||
      pathname === '/api/v1/analytics/flags' ||
      pathname === '/analytics/flags'
    ) {
      this.auditTracker.record({
        method: req.method || 'POST',
        path: pathname,
        category: 'analytics',
        identityMatched: true,
        traitsProvided: [],
        responseStatus: 200,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }

    // 5. Fallback / 404
    this.auditTracker.record({
      method: req.method || 'GET',
      path: pathname,
      identityMatched: false,
      traitsProvided: [],
      responseStatus: 404,
      driftWarning: `Unexpected 404 endpoint requested: ${pathname}`,
    });
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        detail: `Not found: ${pathname}. BlackBox Replay server emulates /api/v1/flags/ and /api/v1/identities/.`,
      })
    );
  }
}
