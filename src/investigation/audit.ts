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
  category?: 'functional' | 'analytics' | 'document' | 'diagnostic';
}

export interface ReplayAuditSummary {
  totalRequests: number;
  functionalRequests: number;
  matchedFunctionalRequests: number;
  documentRequests: number;
  analyticsRequests: number;
  driftedRequests: number;
  uniqueIdentitiesRequested: string[];
  recentEntries: ReplayAuditEntry[];
  matchedRequests: number; // Preserves backward compatibility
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
      category: entry.category || 'functional',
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
    const functional = this.entries.filter((e) => (e.category || 'functional') === 'functional');
    const analytics = this.entries.filter((e) => e.category === 'analytics');
    const document = this.entries.filter((e) => e.category === 'document');
    const matchedFunctional = functional.filter((e) => e.identityMatched).length;
    const drifted = this.entries.filter((e) => !e.identityMatched).length;
    const uniqueIds = Array.from(
      new Set(this.entries.map((e) => e.requestedIdentifier).filter(Boolean) as string[])
    );

    return {
      totalRequests: this.entries.length,
      functionalRequests: functional.length,
      matchedFunctionalRequests: matchedFunctional,
      documentRequests: document.length,
      analyticsRequests: analytics.length,
      driftedRequests: drifted,
      uniqueIdentitiesRequested: uniqueIds,
      recentEntries: this.entries.slice(-20),
      matchedRequests: matchedFunctional,
    };
  }

  clear(): void {
    this.entries = [];
  }
}
