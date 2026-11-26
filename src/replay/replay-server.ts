import http from 'node:http';
import type { BlackBoxSnapshot } from '../core/types.js';

export interface ReplayServerOptions {
  snapshot: BlackBoxSnapshot;
  port?: number;
  host?: string;
  silent?: boolean;
}

export interface ReplayServerStatus {
  running: boolean;
  port: number;
  host: string;
  snapshotId: string;
  uptimeSeconds: number;
  requestCount: number;
  lastRequestTime?: string;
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

  constructor(options: ReplayServerOptions) {
    this.snapshot = options.snapshot;
    this.port = options.port ?? 8787;
    this.host = options.host ?? '127.0.0.1';
    this.silent = options.silent ?? false;
  }

  /**
   * Builds protocol-compliant rawFlags array if missing from snapshot.
   */
  private getStandardRawFlags(): any[] {
    if (Array.isArray(this.snapshot.evaluation.rawFlags) && this.snapshot.evaluation.rawFlags.length > 0) {
      return this.snapshot.evaluation.rawFlags;
    }

    return this.snapshot.evaluation.flags.map((f, index) => ({
      id: f.id || index + 1,
      feature: {
        id: f.id || index + 1,
        name: f.name,
        type: f.type || 'STANDARD',
      },
      feature_state_value: f.value,
      enabled: f.enabled,
      variant: f.variant || null,
      reason: f.reason || 'REPLAY_SNAPSHOT',
    }));
  }

  /**
   * Starts the HTTP server.
   */
  async start(): Promise<{ port: number; host: string; url: string }> {
    if (this.server) {
      return { port: this.port, host: this.host, url: `http://${this.host}:${this.port}/api/v1/` };
    }

    return new Promise((resolve, reject) => {
      this.startTime = Date.now();
      this.server = http.createServer((req, res) => this.handleRequest(req, res));

      this.server.on('error', (err) => {
        reject(err);
      });

      this.server.listen(this.port, this.host, () => {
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
   * Stops the HTTP server.
   */
  async stop(): Promise<void> {
    if (!this.server) return;

    return new Promise((resolve) => {
      this.server?.close(() => {
        this.server = null;
        resolve();
      });
    });
  }

  getStatus(): ReplayServerStatus {
    return {
      running: this.server !== null,
      port: this.port,
      host: this.host,
      snapshotId: this.snapshot.id,
      uptimeSeconds: this.startTime ? Math.floor((Date.now() - this.startTime) / 1000) : 0,
      requestCount: this.requestCount,
      lastRequestTime: this.lastRequestTime,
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

    if (pathname === '/blackbox/snapshot') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(this.snapshot, null, 2));
      return;
    }

    if (pathname === '/' || pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: 'flagsmith-blackbox-replay', snapshot: this.snapshot.id }));
      return;
    }

    // 1. Endpoint: GET /api/v1/flags/ (or /flags/)
    if (pathname === '/api/v1/flags/' || pathname === '/flags/' || pathname === '/api/v1/flags' || pathname === '/flags') {
      const rawFlags = this.getStandardRawFlags();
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
      const identity = this.snapshot.evaluation.identity;
      const traitsArray = identity?.traits
        ? Object.entries(identity.traits).map(([k, v]) => ({
            trait_key: k,
            trait_value: v,
          }))
        : [];

      if (req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });

        req.on('end', () => {
          let requestedIdentifier = identity?.identifier || 'replayed_user';
          try {
            if (body) {
              const parsed = JSON.parse(body);
              if (parsed.identifier) {
                requestedIdentifier = parsed.identifier;
              }
            }
          } catch {
            // Use default if body not JSON
          }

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
      const requestedIdentifier = url.searchParams.get('identifier') || identity?.identifier || 'replayed_user';
      const responsePayload = {
        identifier: requestedIdentifier,
        flags: rawFlags,
        traits: traitsArray,
      };

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(responsePayload));
      return;
    }

    // 3. Fallback / 404
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        detail: `Not found: ${pathname}. BlackBox Replay server emulates /api/v1/flags/ and /api/v1/identities/.`,
      })
    );
  }
}
