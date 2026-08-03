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

/**
 * Where a call's full output is kept when it is too large to hand back in one
 * message. Same naming as the script that produced it, so the two sit together
 * and a run leaves a readable trail rather than a directory of `.ps1` files
 * whose output vanished into a chat window.
 */
export function flowOutputPath(directory, callId, jobId, date = new Date()) {
  const root = resolve(directory);
  const suffix = String(jobId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'job';
  return join(root, `${timestamp(date)}-${safeStem(callId)}-${suffix}.output.txt`);
}

/**
 * Write the complete output, whatever is sent back over the wire.
 *
 * Deliberately not `wx` like the script: an output file is derived from the run
 * rather than authored by the model, so a rerun overwriting its own earlier
 * output is correct, and failing the call over it would not be. No BOM \u2014 this
 * is read by tooling and by the model, not executed.
 */
export function writeFlowOutput(path, output) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, output ?? '', { encoding: 'utf8' });
  return path;
}
