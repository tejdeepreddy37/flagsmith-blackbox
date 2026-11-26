import { existsSync, readdirSync, readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { validateSnapshot } from '../core/schema.js';
import type { BlackBoxSnapshot } from '../core/types.js';

export interface SnapshotSummary {
  id: string;
  createdAt: string;
  mode: 'environment' | 'identity';
  identifier?: string;
  flagCount: number;
  environmentPrefix: string;
  description?: string;
  integrityValid: boolean;
  filename: string;
}

/**
 * Manages storage, reading, and listing of BlackBox snapshots on disk.
 */
export class SnapshotStorage {
  private storageDir: string;

  constructor(storageDir: string) {
    this.storageDir = resolve(storageDir);
    if (!existsSync(this.storageDir)) {
      mkdirSync(this.storageDir, { recursive: true });
    }
  }

  getDirectory(): string {
    return this.storageDir;
  }

  /**
   * Saves a validated snapshot to disk.
   */
  saveSnapshot(snapshot: BlackBoxSnapshot): { filepath: string; id: string } {
    const filename = `${snapshot.id}.json`;
    const filepath = join(this.storageDir, filename);
    const content = JSON.stringify(snapshot, null, 2) + '\n';
    writeFileSync(filepath, content, 'utf-8');
    return { filepath, id: snapshot.id };
  }

  /**
   * Reads and verifies a snapshot by ID or filename.
   */
  getSnapshot(idOrFilename: string): { snapshot?: BlackBoxSnapshot; error?: string } {
    let filename = idOrFilename;
    if (!filename.endsWith('.json')) {
      filename = `${filename}.json`;
    }

    const filepath = join(this.storageDir, filename);
    if (!existsSync(filepath)) {
      return { error: `Snapshot '${idOrFilename}' not found in ${this.storageDir}` };
    }

    try {
      const raw = readFileSync(filepath, 'utf-8');
      const parsed = JSON.parse(raw);
      const validation = validateSnapshot(parsed);

      if (!validation.valid || !validation.snapshot) {
        return {
          error: `Snapshot integrity check failed: ${validation.errors?.join(', ')}`,
        };
      }

      return { snapshot: validation.snapshot };
    } catch (err) {
      return { error: `Failed to read snapshot file: ${(err as Error).message}` };
    }
  }

  /**
   * Lists all snapshots in the storage directory with summary metadata.
   */
  listSnapshots(): SnapshotSummary[] {
    if (!existsSync(this.storageDir)) {
      return [];
    }

    const files = readdirSync(this.storageDir).filter((f) => f.endsWith('.json'));
    const summaries: SnapshotSummary[] = [];

    for (const file of files) {
      try {
        const filepath = join(this.storageDir, file);
        const raw = readFileSync(filepath, 'utf-8');
        const parsed = JSON.parse(raw);
        const validation = validateSnapshot(parsed);

        if (parsed.id && parsed.createdAt && parsed.evaluation) {
          summaries.push({
            id: parsed.id,
            createdAt: parsed.createdAt,
            mode: parsed.evaluation.mode || 'environment',
            identifier: parsed.evaluation.identity?.identifier,
            flagCount: Array.isArray(parsed.evaluation.flags) ? parsed.evaluation.flags.length : 0,
            environmentPrefix: parsed.environment?.keyPrefix || 'unknown',
            description: parsed.description,
            integrityValid: validation.valid,
            filename: file,
          });
        }
      } catch {
        // Skip unparseable non-snapshot JSON files gracefully
      }
    }

    // Sort newest first
    return summaries.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  /**
   * Deletes a snapshot by ID.
   */
  deleteSnapshot(idOrFilename: string): boolean {
    let filename = idOrFilename;
    if (!filename.endsWith('.json')) {
      filename = `${filename}.json`;
    }

    const filepath = join(this.storageDir, filename);
    if (existsSync(filepath)) {
      unlinkSync(filepath);
      return true;
    }
    return false;
  }
}
