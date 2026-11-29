/**
 * Core type definitions for Flagsmith BlackBox.
 * Defines the immutable, versioned snapshot specification and configuration models.
 */

export interface BlackBoxFlag {
  id?: number;
  name: string;
  enabled: boolean;
  value: any;
  type?: 'STANDARD' | 'MULTIVARIATE' | string;
  variant?: string | null;
  reason?: string;
}

export interface BlackBoxTrait {
  key: string;
  value: any;
  redacted?: boolean;
}

export interface BlackBoxIdentityContext {
  identifier: string;
  traits: Record<string, any>;
  evaluatedSegments?: string[];
}

export interface BlackBoxEnvironmentMeta {
  keyPrefix: string; // e.g. "ser.development_..." (first 10 chars only, no secrets)
  name?: string;
  projectId?: number | string;
}

export interface BlackBoxSourceMeta {
  capturedBy: 'cli' | 'sdk-middleware' | 'test-harness';
  clientVersion: string;
  flagsmithApiUrl: string;
  sdkPackage?: string;
  nodeVersion?: string;
  platform?: string;
  captureDurationMs?: number;
}

export interface BlackBoxEvaluationPayload {
  mode: 'environment' | 'identity';
  identity?: BlackBoxIdentityContext;
  flags: BlackBoxFlag[];
  /**
   * Raw Flagsmith API v1 payload as returned by self-hosted Flagsmith.
   * Preserved for 100% exact protocol compatibility when replaying to official SDKs.
   */
  rawFlags: any[];
}

export interface BlackBoxSnapshot {
  schemaVersion: '1.0.0';
  id: string; // e.g. "snap_20261126_a8f3b2"
  createdAt: string; // ISO 8601 string
  description?: string;
  environment: BlackBoxEnvironmentMeta;
  source: BlackBoxSourceMeta;
  evaluation: BlackBoxEvaluationPayload;
  redactions: string[];
  checksum: string; // SHA-256 of normalized evaluation payload
}

export interface BlackBoxConfig {
  flagsmithApiUrl: string;
  environmentKey?: string;
  storageDir: string;
  replayPort: number;
  replayHost: string;
  redactTraits: string[];
  strictChecksum: boolean;
}

export interface BlackBoxDoctorCheck {
  name: string;
  passed: boolean;
  message: string;
  remediation?: string;
}
