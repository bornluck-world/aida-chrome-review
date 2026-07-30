import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const MAX_STEM_LENGTH = 96;

function safeStem(value) {
  const normalized = String(value ?? 'flow-call')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, MAX_STEM_LENGTH);
  return normalized || 'flow-call';
}

function timestamp(date) {
  return date.toISOString().replace(/\D/g, '').slice(0, 14);
}

/**
 * Choose a unique, Windows-safe path without using any page-authored text as
 * a directory. The job id prevents calls from separate Flow runs overwriting
 * one another even when ChatGPT reuses a call id.
 */
export function flowScriptPath(directory, callId, jobId, date = new Date()) {
  const root = resolve(directory);
  const suffix = String(jobId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'job';
  return join(root, `${timestamp(date)}-${safeStem(callId)}-${suffix}.ps1`);
}

/**
 * Persist exactly the approved command. UTF-8 BOM keeps non-ASCII scripts
 * readable to both Windows PowerShell 5.1 and modern PowerShell.
 */
export function materializePowerShellScript(path, command) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `\uFEFF${command}`, { encoding: 'utf8', flag: 'wx' });
  return path;
}
