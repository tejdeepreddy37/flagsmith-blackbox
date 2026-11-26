import http from 'node:http';

export interface MockFlagsmithOptions {
  port?: number;
  host?: string;
  flags?: any[];
  identities?: Record<string, { flags: any[]; traits: Record<string, any> }>;
}

/**
 * Embedded Mock Flagsmith Server.
 * Emulates self-hosted Flagsmith API v1 endpoints for reproducible local testing and demo workflows.
 */
export class MockFlagsmithServer {
  private port: number;
  private host: string;
  private server: http.Server | null = null;
  private flags: any[];
  private identities: Record<string, { flags: any[]; traits: Record<string, any> }>;

  constructor(options: MockFlagsmithOptions = {}) {
    this.port = options.port ?? 8000;
    this.host = options.host ?? '127.0.0.1';
    this.flags = options.flags ?? [
      {
        id: 101,
        feature: { id: 101, name: 'dynamic_pricing', type: 'STANDARD' },
        enabled: true,
        feature_state_value: null,
      },
      {
        id: 102,
        feature: { id: 102, name: 'checkout_v2', type: 'STANDARD' },
        enabled: true,
        feature_state_value: null,
      },
      {
        id: 103,
        feature: { id: 103, name: 'legacy_tax_calculator', type: 'STANDARD' },
        enabled: false,
        feature_state_value: null,
      },
      {
        id: 104,
        feature: { id: 104, name: 'tier_discount', type: 'STANDARD' },
        enabled: true,
        feature_state_value: JSON.stringify({ enterprise: 0.25, pro: 0.1 }),
      },
    ];

    this.identities = options.identities ?? {
      eur_customer_442: {
        flags: [
          {
            id: 101,
            feature: { id: 101, name: 'dynamic_pricing', type: 'STANDARD' },
            enabled: true,
            feature_state_value: null,
          },
          {
            id: 102,
            feature: { id: 102, name: 'checkout_v2', type: 'STANDARD' },
            enabled: true,
            feature_state_value: null,
          },
          {
            id: 103,
            feature: { id: 103, name: 'legacy_tax_calculator', type: 'STANDARD' },
            enabled: false, // The breaking trigger: legacy tax is off, but EU VAT config is absent!
            feature_state_value: null,
          },
          {
            id: 104,
            feature: { id: 104, name: 'tier_discount', type: 'STANDARD' },
            enabled: true,
            feature_state_value: JSON.stringify({ enterprise: 0.25, pro: 0.1 }),
          },
        ],
        traits: {
          region: 'EU',
          tier: 'enterprise',
          company: 'Acme Europe GmbH',
        },
      },
    };
  }

  async start(): Promise<{ port: number; host: string; url: string }> {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handle(req, res));
      this.server.on('error', reject);
      this.server.listen(this.port, this.host, () => {
        const address = this.server?.address() as any;
        const actualPort = address ? address.port : this.port;
        resolve({
          port: actualPort,
          host: this.host,
          url: `http://${this.host}:${actualPort}/api/v1/`,
        });
      });
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve) => {
      if (this.server) {
        this.server.close(() => {
          this.server = null;
          resolve();
        });
      } else {
        resolve();
      }
    });
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = new URL(req.url || '/', `http://${this.host}:${this.port}`);
    const pathname = url.pathname;

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');

    // Health
    if (pathname === '/' || pathname === '/health') {
      res.writeHead(200);
      res.end(JSON.stringify({ status: 'ok', service: 'mock-flagsmith-backend' }));
      return;
    }

    // Flags: GET /api/v1/flags/
    if (pathname === '/api/v1/flags/' || pathname === '/flags/') {
      res.writeHead(200);
      res.end(JSON.stringify(this.flags));
      return;
    }

    // Identities: POST or GET /api/v1/identities/
    if (pathname === '/api/v1/identities/' || pathname === '/identities/') {
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          let identifier = 'anonymous';
          let inputTraits: Record<string, any> = {};

          try {
            if (body) {
              const data = JSON.parse(body);
              if (data.identifier) identifier = data.identifier;
              if (Array.isArray(data.traits)) {
                for (const t of data.traits) {
                  if (t.trait_key) inputTraits[t.trait_key] = t.trait_value;
                }
              }
            }
          } catch {
            // ignore
          }

          const existing = this.identities[identifier];
          const flags = existing ? existing.flags : this.flags;
          const mergedTraits = existing ? { ...existing.traits, ...inputTraits } : inputTraits;

          const response = {
            identifier,
            flags,
            traits: Object.entries(mergedTraits).map(([k, v]) => ({ trait_key: k, trait_value: v })),
          };

          res.writeHead(200);
          res.end(JSON.stringify(response));
        });
        return;
      }

      // GET identities
      const id = url.searchParams.get('identifier') || 'anonymous';
      const existing = this.identities[id];
      const flags = existing ? existing.flags : this.flags;
      const traits = existing ? existing.traits : {};

      const response = {
        identifier: id,
        flags,
        traits: Object.entries(traits).map(([k, v]) => ({ trait_key: k, trait_value: v })),
      };

      res.writeHead(200);
      res.end(JSON.stringify(response));
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ detail: 'Not found' }));
  }
}
