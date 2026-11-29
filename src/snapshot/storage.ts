import { existsSync, readdirSync, readFileSync, writeFileSync, unlinkSync, mkdirSync, renameSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomBytes } from 'node:crypto';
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
 * Manages atomic storage, reading, and listing of BlackBox snapshots on disk.
 */
export class SnapshotStorage {
  private storageDir: string;

  constructor(storageDir: string) {
    this.storageDir = resolve(storageDir);
    if (!existsSync(this.storageDir)) {
      mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
    }
  }

  getDirectory(): string {
    return this.storageDir;
  }

  /**
   * Saves a validated snapshot to disk atomically.
   * Writes to a temporary file first and renames to prevent partial/corrupted writes.
   * Sets restrictive 0o600 file permissions for local developer security.
   */
  saveSnapshot(snapshot: BlackBoxSnapshot): { filepath: string; id: string } {
    const filename = `${snapshot.id}.json`;
    const filepath = join(this.storageDir, filename);
    const tempFile = join(this.storageDir, `.${snapshot.id}.tmp.${randomBytes(4).toString('hex')}`);
    const content = JSON.stringify(snapshot, null, 2) + '\n';

    // Atomic write pattern: write to tmp file with safe permissions, then rename
    writeFileSync(tempFile, content, { encoding: 'utf-8', mode: 0o600 });
    try {
      renameSync(tempFile, filepath);
    } catch (err) {
      try {
        if (existsSync(tempFile)) unlinkSync(tempFile);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }

    return { filepath, id: snapshot.id };
  }

  /**
   * Reads and verifies a snapshot by ID, filename, or direct file path.
   */
  getSnapshot(idOrPath: string): { snapshot?: BlackBoxSnapshot; error?: string; valid: boolean } {
    let filepath = resolve(idOrPath);

    // If direct path doesn't exist, check storageDir
    if (!existsSync(filepath)) {
      let filename = idOrPath;
      if (!filename.endsWith('.json')) {
        filename = `${filename}.json`;
      }
      filepath = join(this.storageDir, filename);
    }

    if (!existsSync(filepath)) {
      return { valid: false, error: `Snapshot '${idOrPath}' not found (checked: ${filepath})` };
    }

    try {
      const raw = readFileSync(filepath, 'utf-8');
      const parsed = JSON.parse(raw);
      const validation = validateSnapshot(parsed);

      if (!validation.valid || !validation.snapshot) {
        return {
          valid: false,
          error: `Snapshot integrity check failed: ${validation.errors?.join(', ')}`,
        };
      }

      return { valid: true, snapshot: validation.snapshot };
    } catch (err) {
      return { valid: false, error: `Failed to read snapshot file: ${(err as Error).message}` };
    }
  }

  /**
   * Lists all snapshots in the storage directory with summary metadata.
   */
  listSnapshots(): SnapshotSummary[] {
    if (!existsSync(this.storageDir)) {
      return [];
    }

    const files = readdirSync(this.storageDir).filter((f) => f.endsWith('.json') && !f.startsWith('.'));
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
   * Deletes a snapshot by ID or path.
   */
  deleteSnapshot(idOrPath: string): boolean {
    let filepath = resolve(idOrPath);
    if (!existsSync(filepath)) {
      let filename = idOrPath;
      if (!filename.endsWith('.json')) {
        filename = `${filename}.json`;
      }
      filepath = join(this.storageDir, filename);
    }

    if (existsSync(filepath)) {
      unlinkSync(filepath);
      return true;
    }
    return false;
  }
}
