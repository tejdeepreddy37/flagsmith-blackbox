import type { BlackBoxFlag, BlackBoxIdentityContext } from '../core/types.js';

export interface FlagsmithFetchOptions {
  apiUrl: string;
  environmentKey: string;
  timeoutMs?: number;
}

export interface FlagsmithFetchResult {
  flags: BlackBoxFlag[];
  rawFlags: any[];
  identity?: BlackBoxIdentityContext;
}

/**
 * Normalizes trailing slash on API URLs.
 */
export function normalizeApiUrl(url: string): string {
  let normalized = url.trim();
  if (!normalized.endsWith('/')) {
    normalized += '/';
  }
  return normalized;
}

/**
 * Real Flagsmith API Client.
 * Communicates directly with Flagsmith v1 REST protocol using Node native fetch.
 */
export class FlagsmithClient {
  private apiUrl: string;
  private environmentKey: string;
  private timeoutMs: number;

  constructor(options: FlagsmithFetchOptions) {
    this.apiUrl = normalizeApiUrl(options.apiUrl);
    this.environmentKey = options.environmentKey;
    this.timeoutMs = options.timeoutMs ?? 10000;
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Healthcheck: Tests connection to the Flagsmith endpoint.
   */
  async checkHealth(): Promise<{ reachable: boolean; status?: number; error?: string }> {
    try {
      // Check /flags/ endpoint with Environment Key
      const res = await this.fetchWithTimeout(`${this.apiUrl}flags/`, {
        method: 'GET',
        headers: {
          'X-Environment-Key': this.environmentKey,
          Accept: 'application/json',
        },
      });

      if (res.ok) {
        return { reachable: true, status: res.status };
      }

      const text = await res.text();
      return {
        reachable: false,
        status: res.status,
        error: `Flagsmith returned HTTP ${res.status}: ${text.slice(0, 200)}`,
      };
    } catch (err) {
      return {
        reachable: false,
        error: (err as Error).message,
      };
    }
  }

  /**
   * Fetches environment-level feature flags from Flagsmith (GET /api/v1/flags/).
   */
  async getEnvironmentFlags(): Promise<FlagsmithFetchResult> {
    const res = await this.fetchWithTimeout(`${this.apiUrl}flags/`, {
      method: 'GET',
      headers: {
        'X-Environment-Key': this.environmentKey,
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to fetch environment flags from Flagsmith [HTTP ${res.status}]: ${errText}`);
    }

    const rawArray = (await res.json()) as any[];
    const parsedFlags: BlackBoxFlag[] = rawArray.map((item) => ({
      id: item.feature?.id ?? item.id,
      name: item.feature?.name ?? item.feature_name ?? 'unknown_flag',
      enabled: Boolean(item.enabled),
      value: item.feature_state_value ?? null,
      type: item.feature?.type ?? 'STANDARD',
      variant: item.variant ?? null,
      reason: item.reason ?? 'DEFAULT',
    }));

    return {
      flags: parsedFlags,
      rawFlags: rawArray,
    };
  }

  /**
   * Evaluates identity-level feature flags and traits from Flagsmith.
   * If readOnly is true, uses GET /api/v1/identities/?identifier=... ensuring zero mutations in production.
   * If traits are provided without readOnly, uses POST /api/v1/identities/ to evaluate specific trait combinations.
   */
  async getIdentityFlags(
    identifier: string,
    traits?: Record<string, any>,
    readOnly?: boolean
  ): Promise<FlagsmithFetchResult> {
    if (readOnly) {
      if (traits && Object.keys(traits).length > 0) {
        throw new Error(
          'Read-only capture error: Providing traits requires POST /identities/ which mutates upstream Flagsmith. Omit --traits or remove --read-only to proceed.'
        );
      }

      // Safe non-mutating GET /api/v1/identities/?identifier=...
      const res = await this.fetchWithTimeout(`${this.apiUrl}identities/?identifier=${encodeURIComponent(identifier)}`, {
        method: 'GET',
        headers: {
          'X-Environment-Key': this.environmentKey,
          Accept: 'application/json',
        },
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Failed to fetch identity flags in read-only mode [HTTP ${res.status}]: ${errText}`);
      }

      const data = (await res.json()) as any;
      const rawFlags = Array.isArray(data.flags) ? data.flags : [];

      const parsedFlags: BlackBoxFlag[] = rawFlags.map((item: any) => ({
        id: item.feature?.id ?? item.id,
        name: item.feature?.name ?? item.feature_name ?? 'unknown_flag',
        enabled: Boolean(item.enabled),
        value: item.feature_state_value ?? null,
        type: item.feature?.type ?? 'STANDARD',
        variant: item.variant ?? null,
        reason: item.reason ?? 'IDENTITY_EVALUATION',
      }));

      const parsedTraits: Record<string, any> = {};
      if (Array.isArray(data.traits)) {
        for (const t of data.traits) {
          if (t && t.trait_key) {
            parsedTraits[t.trait_key] = t.trait_value;
          }
        }
      }

      return {
        flags: parsedFlags,
        rawFlags,
        identity: {
          identifier,
          traits: parsedTraits,
        },
      };
    }

    const formattedTraits = traits
      ? Object.entries(traits).map(([key, val]) => ({
          trait_key: key,
          trait_value: val,
        }))
      : [];

    const res = await this.fetchWithTimeout(`${this.apiUrl}identities/`, {
      method: 'POST',
      headers: {
        'X-Environment-Key': this.environmentKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        identifier,
        traits: formattedTraits,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to evaluate identity flags from Flagsmith [HTTP ${res.status}]: ${errText}`);
    }

    const data = (await res.json()) as any;
    const rawFlags = Array.isArray(data.flags) ? data.flags : [];

    const parsedFlags: BlackBoxFlag[] = rawFlags.map((item: any) => ({
      id: item.feature?.id ?? item.id,
      name: item.feature?.name ?? item.feature_name ?? 'unknown_flag',
      enabled: Boolean(item.enabled),
      value: item.feature_state_value ?? null,
      type: item.feature?.type ?? 'STANDARD',
      variant: item.variant ?? null,
      reason: item.reason ?? 'IDENTITY_OVERRIDE',
    }));

    const parsedTraits: Record<string, any> = {};
    if (Array.isArray(data.traits)) {
      for (const t of data.traits) {
        if (t && t.trait_key) {
          parsedTraits[t.trait_key] = t.trait_value;
        }
      }
    } else if (traits) {
      Object.assign(parsedTraits, traits);
    }

    return {
      flags: parsedFlags,
      rawFlags,
      identity: {
        identifier,
        traits: parsedTraits,
      },
    };
  }
}
