export interface ReplayAuditEntry {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  requestedIdentifier?: string;
  identityMatched: boolean;
  traitsProvided: string[];
  responseStatus: number;
  driftWarning?: string;
}

export interface ReplayAuditSummary {
  totalRequests: number;
  matchedRequests: number;
  driftedRequests: number;
  uniqueIdentitiesRequested: string[];
  recentEntries: ReplayAuditEntry[];
}

/**
 * In-memory audit telemetry tracker for the BlackBox Replay Server.
 * Records every request evaluated by connecting SDKs and detects identity drift.
 */
export class ReplayAuditTracker {
  private entries: ReplayAuditEntry[] = [];
  private maxEntries: number;

  constructor(maxEntries: number = 200) {
    this.maxEntries = maxEntries;
  }

  record(entry: Omit<ReplayAuditEntry, 'id' | 'timestamp'>): ReplayAuditEntry {
    const fullEntry: ReplayAuditEntry = {
      ...entry,
      id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
    };

    this.entries.push(fullEntry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }

    return fullEntry;
  }

  getEntries(): ReplayAuditEntry[] {
    return [...this.entries];
  }

  getSummary(capturedIdentifier?: string): ReplayAuditSummary {
    const matched = this.entries.filter((e) => e.identityMatched).length;
    const drifted = this.entries.filter((e) => !e.identityMatched && e.requestedIdentifier).length;
    const uniqueIds = Array.from(
      new Set(this.entries.map((e) => e.requestedIdentifier).filter(Boolean) as string[])
    );

    return {
      totalRequests: this.entries.length,
      matchedRequests: matched,
      driftedRequests: drifted,
      uniqueIdentitiesRequested: uniqueIds,
      recentEntries: this.entries.slice(-20),
    };
  }

  clear(): void {
    this.entries = [];
  }
}
