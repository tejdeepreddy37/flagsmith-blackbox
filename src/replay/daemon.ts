import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fork } from 'node:child_process';
import type { BlackBoxSnapshot } from '../core/types.js';

export interface DaemonInfo {
  pid: number;
  snapshotId: string;
  port: number;
  host: string;
  startedAt: string;
}

/**
 * Manages background replay server processes and PID tracking.
 */
export class ReplayDaemonManager {
  private projectDir: string;
  private pidFilePath: string;

  constructor(projectDir: string = process.cwd()) {
    this.projectDir = resolve(projectDir);
    this.pidFilePath = join(this.projectDir, '.blackbox', 'replay.pid');
  }

  getPidFile(): string {
    return this.pidFilePath;
  }

  getRunningDaemon(): DaemonInfo | null {
    if (!existsSync(this.pidFilePath)) {
      return null;
    }

    try {
      const raw = readFileSync(this.pidFilePath, 'utf-8');
      const info = JSON.parse(raw) as DaemonInfo;

      // Verify if process is actually alive
      process.kill(info.pid, 0);
      return info;
    } catch {
      // Process is dead or file is corrupted, clean up
      this.clearPidFile();
      return null;
    }
  }

  saveDaemon(info: DaemonInfo): void {
    writeFileSync(this.pidFilePath, JSON.stringify(info, null, 2) + '\n', 'utf-8');
  }

  clearPidFile(): void {
    if (existsSync(this.pidFilePath)) {
      unlinkSync(this.pidFilePath);
    }
  }

  /**
   * Stops any running replay daemon cleanly.
   */
  stopDaemon(): { stopped: boolean; pid?: number; message: string } {
    const running = this.getRunningDaemon();
    if (!running) {
      return { stopped: false, message: 'No BlackBox replay daemon is currently running.' };
    }

    try {
      process.kill(running.pid, 'SIGTERM');
      this.clearPidFile();
      return {
        stopped: true,
        pid: running.pid,
        message: `Stopped BlackBox replay daemon (PID ${running.pid}) on port ${running.port}.`,
      };
    } catch (err) {
      this.clearPidFile();
      return {
        stopped: false,
        pid: running.pid,
        message: `Failed to terminate process ${running.pid}: ${(err as Error).message}`,
      };
    }
  }
}
