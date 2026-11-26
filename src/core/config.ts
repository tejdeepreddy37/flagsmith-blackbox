import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import type { BlackBoxConfig } from './types.js';

export const DEFAULT_CONFIG: BlackBoxConfig = {
  flagsmithApiUrl: process.env.FLAGSMITH_API_URL || 'http://localhost:8000/api/v1/',
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY || undefined,
  storageDir: process.env.BLACKBOX_STORAGE_DIR || '.blackbox/snapshots',
  replayPort: Number(process.env.BLACKBOX_REPLAY_PORT) || 8787,
  replayHost: process.env.BLACKBOX_REPLAY_HOST || '127.0.0.1',
  redactTraits: [
    'password',
    'secret',
    'token',
    'ssn',
    'credit_card',
    'creditCard',
    'apiKey',
    'auth',
    'authorization',
    'access_token',
    'private_key',
  ],
  strictChecksum: true,
};

const CONFIG_FILE_NAME = 'blackbox.json';

/**
 * Loads configuration from blackbox.json or falls back to environment variables and defaults.
 * Guarantees that secrets are not required in blackbox.json if passed via environment variables.
 */
export function loadConfig(projectDir: string = process.cwd()): BlackBoxConfig {
  const configPath = resolve(projectDir, CONFIG_FILE_NAME);
  let fileConfig: Partial<BlackBoxConfig> = {};

  if (existsSync(configPath)) {
    try {
      const raw = readFileSync(configPath, 'utf-8');
      fileConfig = JSON.parse(raw);
    } catch (err) {
      console.warn(`[BlackBox] Warning: Failed to parse ${CONFIG_FILE_NAME}: ${(err as Error).message}`);
    }
  }

  // Merge precedence: ENV > fileConfig > DEFAULT_CONFIG
  return {
    flagsmithApiUrl: process.env.FLAGSMITH_API_URL || fileConfig.flagsmithApiUrl || DEFAULT_CONFIG.flagsmithApiUrl,
    environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY || fileConfig.environmentKey || undefined,
    storageDir: resolve(projectDir, process.env.BLACKBOX_STORAGE_DIR || fileConfig.storageDir || DEFAULT_CONFIG.storageDir),
    replayPort: Number(process.env.BLACKBOX_REPLAY_PORT) || fileConfig.replayPort || DEFAULT_CONFIG.replayPort,
    replayHost: process.env.BLACKBOX_REPLAY_HOST || fileConfig.replayHost || DEFAULT_CONFIG.replayHost,
    redactTraits: fileConfig.redactTraits || DEFAULT_CONFIG.redactTraits,
    strictChecksum: fileConfig.strictChecksum ?? DEFAULT_CONFIG.strictChecksum,
  };
}

/**
 * Initializes blackbox.json in the target directory with safe configuration templates.
 */
export function initConfig(projectDir: string = process.cwd()): { path: string; created: boolean } {
  const configPath = resolve(projectDir, CONFIG_FILE_NAME);
  const storageDir = resolve(projectDir, DEFAULT_CONFIG.storageDir);

  if (!existsSync(storageDir)) {
    mkdirSync(storageDir, { recursive: true });
  }

  // Also ensure .gitignore in .blackbox directory to avoid accidental commits of sensitive snapshots
  const blackboxDir = resolve(projectDir, '.blackbox');
  if (!existsSync(blackboxDir)) {
    mkdirSync(blackboxDir, { recursive: true });
  }

  const gitignorePath = join(blackboxDir, '.gitignore');
  if (!existsSync(gitignorePath)) {
    writeFileSync(gitignorePath, '# BlackBox runtime & PID files\nreplay.pid\nreplay.log\n');
  }

  if (existsSync(configPath)) {
    return { path: configPath, created: false };
  }

  const initialConfig = {
    $schema: 'https://flagsmith-blackbox.dev/schema/config.json',
    flagsmithApiUrl: 'http://localhost:8000/api/v1/',
    storageDir: '.blackbox/snapshots',
    replayPort: 8787,
    replayHost: '127.0.0.1',
    redactTraits: DEFAULT_CONFIG.redactTraits,
    strictChecksum: true,
  };

  writeFileSync(configPath, JSON.stringify(initialConfig, null, 2) + '\n', 'utf-8');
  return { path: configPath, created: true };
}
