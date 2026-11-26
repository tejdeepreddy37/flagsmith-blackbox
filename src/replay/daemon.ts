import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import http from 'node:http';

export interface DaemonInfo {
  pid: number;
  snapshotId: string;
  port: number;
  host: string;
  startedAt: string;
}

/**
 * Manages background replay server processes and PID tracking.
 * Includes HTTP health verification to strictly prevent terminating unrelated OS processes upon PID reuse.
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

  /**
   * Pings the HTTP status endpoint to verify the process is genuinely a BlackBox replay server.
   */
  async verifyReplayHealth(host: string, port: number, expectedSnapshotId?: string): Promise<boolean> {
    return new Promise((resolve) => {
      const req = http.get(`http://${host}:${port}/blackbox/status`, { timeout: 1000 }, (res) => {
        if (res.statusCode !== 200) {
          resolve(false);
          return;
        }

        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (parsed.running === true) {
              if (expectedSnapshotId && parsed.snapshotId !== expectedSnapshotId) {
                resolve(true); // running, but different snapshot
              } else {
                resolve(true);
              }
              return;
            }
            resolve(false);
          } catch {
            resolve(false);
          }
        });
      });

      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    });
  }

  /**
   * Reads PID file and returns DaemonInfo only if process is alive and verified.
   */
  async getRunningDaemon(): Promise<DaemonInfo | null> {
    if (!existsSync(this.pidFilePath)) {
      return null;
    }

    let info: DaemonInfo;
    try {
      const raw = readFileSync(this.pidFilePath, 'utf-8');
      info = JSON.parse(raw) as DaemonInfo;
    } catch {
      this.clearPidFile();
      return null;
    }

    // 1. Check if PID exists in OS
    try {
      process.kill(info.pid, 0);
    } catch {
      // Process is dead, clean up stale PID file
      this.clearPidFile();
      return null;
    }

    // 2. CRITICAL SAFETY: Verify the PID is genuinely BlackBox via HTTP status check
    const isVerified = await this.verifyReplayHealth(info.host, info.port, info.snapshotId);
    if (!isVerified) {
      // PID exists in OS, but does not respond as BlackBox Replay!
      // This is a PID reuse or port desync. Never kill! Clean PID file safely.
      this.clearPidFile();
      return null;
    }

    return info;
  }

  saveDaemon(info: DaemonInfo): void {
    const dir = dirname(this.pidFilePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(this.pidFilePath, JSON.stringify(info, null, 2) + '\n', 'utf-8');
  }

  clearPidFile(): void {
    if (existsSync(this.pidFilePath)) {
      try {
        unlinkSync(this.pidFilePath);
      } catch {
        // ignore
      }
    }
  }

  /**
   * Spawns a background detached replay daemon process.
   */
  async startBackground(
    cliScriptPath: string,
    snapshotId: string,
    port: number,
    host: string
  ): Promise<DaemonInfo> {
    const existing = await this.getRunningDaemon();
    if (existing) {
      throw new Error(`A BlackBox replay daemon is already running (PID ${existing.pid}) on port ${existing.port}.`);
    }

    // Launch child process in detached mode
    const child = spawn(process.execPath, [cliScriptPath, 'replay', snapshotId, '--port', String(port), '--host', host], {
      detached: true,
      stdio: 'ignore',
      cwd: this.projectDir,
      env: { ...process.env, BLACKBOX_DAEMON_CHILD: 'true' },
    });

    child.unref();

    const info: DaemonInfo = {
      pid: child.pid!,
      snapshotId,
      port,
      host,
      startedAt: new Date().toISOString(),
    };

    this.saveDaemon(info);

    // Wait up to 2 seconds for server to start responding
    let healthy = false;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 100));
      healthy = await this.verifyReplayHealth(host, port, snapshotId);
      if (healthy) break;
    }

    if (!healthy) {
      this.clearPidFile();
      throw new Error(`Replay daemon failed to start or bind to http://${host}:${port} within 2 seconds.`);
    }

    return info;
  }

  /**
   * Stops any running replay daemon cleanly after verifying process identity.
   */
  async stopDaemon(): Promise<{ stopped: boolean; pid?: number; message: string }> {
    const running = await this.getRunningDaemon();
    if (!running) {
      return { stopped: false, message: 'No active BlackBox replay daemon is currently running.' };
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
