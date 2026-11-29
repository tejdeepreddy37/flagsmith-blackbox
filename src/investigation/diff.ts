import type { BlackBoxSnapshot, BlackBoxFlag } from '../core/types.js';

export interface FlagDiff {
  name: string;
  type: 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED';
  enabledBefore?: boolean;
  enabledAfter?: boolean;
  valueBefore?: any;
  valueAfter?: any;
  variantBefore?: string | null;
  variantAfter?: string | null;
}

export interface TraitDiff {
  key: string;
  type: 'ADDED' | 'REMOVED' | 'CHANGED' | 'UNCHANGED';
  valueBefore?: any;
  valueAfter?: any;
}

export interface SnapshotDiffResult {
  snapshotA: { id: string; createdAt: string; identifier?: string };
  snapshotB: { id: string; createdAt: string; identifier?: string };
  identical: boolean;
  summary: {
    flagsChanged: number;
    flagsAdded: number;
    flagsRemoved: number;
    traitsChanged: number;
    traitsAdded: number;
    traitsRemoved: number;
  };
  flagDiffs: FlagDiff[];
  traitDiffs: TraitDiff[];
  rootCauseSuspects: string[];
}

/**
 * Recursively canonicalizes values so object key ordering never causes false-positive diffs.
 */
function canonicalValue(val: any): any {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(canonicalValue);
  const sorted: Record<string, any> = {};
  for (const key of Object.keys(val).sort()) {
    sorted[key] = canonicalValue(val[key]);
  }
  return sorted;
}

function areValuesEqual(a: any, b: any): boolean {
  return JSON.stringify(canonicalValue(a)) === JSON.stringify(canonicalValue(b));
}

/**
 * Compares two BlackBox snapshots (e.g. Incident vs Baseline, or User A vs User B).
 * Produces structured diffs of flags, multivariate values, traits, and highlights
 * observed configuration differences (candidate suspects — correlation, not proven causality).
 */
export function diffSnapshots(snapA: BlackBoxSnapshot, snapB: BlackBoxSnapshot): SnapshotDiffResult {
  const flagsA = new Map<string, BlackBoxFlag>(snapA.evaluation.flags.map((f) => [f.name, f]));
  const flagsB = new Map<string, BlackBoxFlag>(snapB.evaluation.flags.map((f) => [f.name, f]));

  const allFlagNames = Array.from(new Set([...flagsA.keys(), ...flagsB.keys()])).sort();
  const flagDiffs: FlagDiff[] = [];
  const rootCauseSuspects: string[] = [];

  let flagsChanged = 0;
  let flagsAdded = 0;
  let flagsRemoved = 0;

  for (const name of allFlagNames) {
    const fA = flagsA.get(name);
    const fB = flagsB.get(name);

    if (!fA && fB) {
      // Flag added in B
      flagsAdded++;
      flagDiffs.push({
        name,
        type: 'ADDED',
        enabledAfter: fB.enabled,
        valueAfter: fB.value,
        variantAfter: fB.variant,
      });
      rootCauseSuspects.push(`Flag '${name}' added in ${snapB.id} (enabled: ${fB.enabled})`);
    } else if (fA && !fB) {
      // Flag removed in B
      flagsRemoved++;
      flagDiffs.push({
        name,
        type: 'REMOVED',
        enabledBefore: fA.enabled,
        valueBefore: fA.value,
        variantBefore: fA.variant,
      });
      rootCauseSuspects.push(`Flag '${name}' missing in ${snapB.id}`);
    } else if (fA && fB) {
      const enabledDiff = fA.enabled !== fB.enabled;
      const valueDiff = !areValuesEqual(fA.value, fB.value);
      const variantDiff = fA.variant !== fB.variant;

      if (enabledDiff || valueDiff || variantDiff) {
        flagsChanged++;
        flagDiffs.push({
          name,
          type: 'CHANGED',
          enabledBefore: fA.enabled,
          enabledAfter: fB.enabled,
          valueBefore: fA.value,
          valueAfter: fB.value,
          variantBefore: fA.variant,
          variantAfter: fB.variant,
        });

        if (enabledDiff) {
          rootCauseSuspects.push(
            `Flag '${name}' state flipped: ${fA.enabled ? 'ENABLED' : 'DISABLED'} ➔ ${fB.enabled ? 'ENABLED' : 'DISABLED'}`
          );
        }
        if (valueDiff) {
          rootCauseSuspects.push(`Flag '${name}' config changed: ${JSON.stringify(fA.value)} ➔ ${JSON.stringify(fB.value)}`);
        }
        if (variantDiff) {
          rootCauseSuspects.push(`Flag '${name}' multivariate variant changed: ${fA.variant || 'none'} ➔ ${fB.variant || 'none'}`);
        }
      }
    }
  }

  // Trait Diffs
  const traitsA = snapA.evaluation.identity?.traits || {};
  const traitsB = snapB.evaluation.identity?.traits || {};
  const allTraitKeys = Array.from(new Set([...Object.keys(traitsA), ...Object.keys(traitsB)])).sort();

  const traitDiffs: TraitDiff[] = [];
  let traitsChanged = 0;
  let traitsAdded = 0;
  let traitsRemoved = 0;

  for (const key of allTraitKeys) {
    const hasA = key in traitsA;
    const hasB = key in traitsB;
    const valA = traitsA[key];
    const valB = traitsB[key];

    if (!hasA && hasB) {
      traitsAdded++;
      traitDiffs.push({ key, type: 'ADDED', valueAfter: valB });
    } else if (hasA && !hasB) {
      traitsRemoved++;
      traitDiffs.push({ key, type: 'REMOVED', valueBefore: valA });
    } else {
      const changed = !areValuesEqual(valA, valB);
      if (changed) {
        traitsChanged++;
        traitDiffs.push({ key, type: 'CHANGED', valueBefore: valA, valueAfter: valB });
      }
    }
  }

  const identical = flagsChanged === 0 && flagsAdded === 0 && flagsRemoved === 0 &&
                    traitsChanged === 0 && traitsAdded === 0 && traitsRemoved === 0;

  return {
    snapshotA: {
      id: snapA.id,
      createdAt: snapA.createdAt,
      identifier: snapA.evaluation.identity?.identifier,
    },
    snapshotB: {
      id: snapB.id,
      createdAt: snapB.createdAt,
      identifier: snapB.evaluation.identity?.identifier,
    },
    identical,
    summary: {
      flagsChanged,
      flagsAdded,
      flagsRemoved,
      traitsChanged,
      traitsAdded,
      traitsRemoved,
    },
    flagDiffs,
    traitDiffs,
    rootCauseSuspects,
  };
}

/**
 * Formats a SnapshotDiffResult into a GitHub Flavored Markdown report
 * suitable for PR descriptions, incident post-mortems, or CI comments.
 */
export function formatDiffMarkdown(diff: SnapshotDiffResult): string {
  const lines: string[] = [];
  lines.push('### 🔍 BlackBox Snapshot Diff Report\n');
  lines.push(`* **Base Snapshot (A):** \`${diff.snapshotA.id}\` (${diff.snapshotA.identifier || 'baseline'})`);
  lines.push(`* **Target Snapshot (B):** \`${diff.snapshotB.id}\` (${diff.snapshotB.identifier || 'baseline'})`);
  lines.push(`* **Status:** ${diff.identical ? '✅ **Identical (No Differences)**' : '⚠ **Context Drift Detected**'}\n`);

  lines.push('#### Summary of Differences');
  lines.push(`* **Flags:** ${diff.summary.flagsChanged} changed, ${diff.summary.flagsAdded} added, ${diff.summary.flagsRemoved} removed`);
  lines.push(`* **Traits:** ${diff.summary.traitsChanged} changed, ${diff.summary.traitsAdded} added, ${diff.summary.traitsRemoved} removed\n`);

  if (diff.rootCauseSuspects.length > 0) {
    lines.push('#### 🚨 Candidate Root-Cause Suspects');
    for (const suspect of diff.rootCauseSuspects) {
      lines.push(`* 👉 **${suspect}**`);
    }
    lines.push('');
  }

  if (diff.flagDiffs.length > 0) {
    lines.push('#### Feature Flag Delta');
    lines.push('| Flag Name | State Before | State After | Value Before | Value After | Diff Type |');
    lines.push('| :--- | :---: | :---: | :---: | :---: | :---: |');
    for (const f of diff.flagDiffs) {
      const stateBefore = f.enabledBefore === undefined ? '-' : f.enabledBefore ? '`ENABLED`' : '`DISABLED`';
      const stateAfter = f.enabledAfter === undefined ? '-' : f.enabledAfter ? '`ENABLED`' : '`DISABLED`';
      const valBefore = f.valueBefore === undefined ? '-' : `\`${JSON.stringify(f.valueBefore)}\``;
      const valAfter = f.valueAfter === undefined ? '-' : `\`${JSON.stringify(f.valueAfter)}\``;
      lines.push(`| \`${f.name}\` | ${stateBefore} | ${stateAfter} | ${valBefore} | ${valAfter} | \`${f.type}\` |`);
    }
    lines.push('');
  }

  if (diff.traitDiffs.length > 0) {
    lines.push('#### Trait Delta');
    lines.push('| Trait Key | Value Before | Value After | Diff Type |');
    lines.push('| :--- | :---: | :---: | :---: |');
    for (const t of diff.traitDiffs) {
      const valBefore = t.valueBefore === undefined ? '-' : `\`${JSON.stringify(t.valueBefore)}\``;
      const valAfter = t.valueAfter === undefined ? '-' : `\`${JSON.stringify(t.valueAfter)}\``;
      lines.push(`| \`${t.key}\` | ${valBefore} | ${valAfter} | \`${t.type}\` |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
