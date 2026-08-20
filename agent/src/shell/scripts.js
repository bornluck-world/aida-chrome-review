import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { SHELLS } from './shells.js';

const MAX_STEM_LENGTH = 96;

function safeStem(value) {
  const normalized = String(value ?? 'flow-call')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, MAX_STEM_LENGTH);
  return normalized || 'flow-call';
}

/**
 * `yyyymmdd-hhmmss`, on the clock the person reading the folder is using.
 *
 * It was `toISOString()`, which is UTC: a command run at 05:27 named itself
 * 2126 the previous day, eight hours and one date off from the stamp the panel
 * puts beside the same turn. A filename is read by a person — sorting is what
 * the date part is for, and it sorts identically either way on one machine.
 */
function timestamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** Words a purpose is made of that say nothing about which call it was. */
const NOISE = /^(the|a|an|to|of|for|and|on|in|is|it|this|that|please|so|we|i)$/;
const MAX_PURPOSE_WORDS = 6;

/**
 * Name a chat command after the round it ran in and what it was for.
 *
 * Chat supplies no call id — Flow's stem — so the name fell back to the job id,
 * which is also the suffix: an 84-character name carrying one UUID twice and
 * nothing about the command. The model already writes a one-line `purpose`
 * with every call, because the approval card shows it, and a folder of
 * `r02-get-todays-date` reads as the sequence of a turn rather than as a heap.
 *
 * Returns null when there is nothing better than the id to say, so the caller
 * keeps the existing fallback rather than writing `r02-` with nothing after it.
 */
export function commandScriptName({ round = null, purpose = '' } = {}) {
  const words = String(purpose ?? '')
    .toLowerCase()
    // Apostrophes are removed rather than separated on, or `today's` becomes
    // `today-s` and the name grows a word that is one letter of punctuation.
    .replace(/['‘’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((word) => word.length > 1 && !NOISE.test(word))
    .slice(0, MAX_PURPOSE_WORDS);
  const prefix = Number.isInteger(round) && round > 0 ? `r${String(round).padStart(2, '0')}` : '';
  const name = [prefix, words.join('-')].filter(Boolean).join('-');
  return name || null;
}

/**
 * Choose a unique, filesystem-safe path without using any page-authored text as
 * a directory. The job id prevents calls from separate Flow runs overwriting
 * one another even when a site reuses a call id.
 *
 * The extension comes from the shell rather than being hardcoded `.ps1`,
 * because it is the one part of the filename that is a claim about the
 * contents: a bash script called `.ps1` is a file that lies to every editor,
 * every syntax highlighter and every person who opens the directory afterwards
 * — which is the audience these files exist for ([D141](../../../SUMMARIZE.md#d141)).
 */
export function flowScriptPath(directory, callId, jobId, date = new Date(), shell = SHELLS.powershell) {
  const root = resolve(directory);
  const suffix = String(jobId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'job';
  const extension = shell?.scriptExtension ?? '.ps1';
  return join(root, `${timestamp(date)}-${safeStem(callId)}-${suffix}${extension}`);
}

/**
 * Persist exactly the approved command.
 *
 * What goes around it is the shell's business and is described on the
 * descriptor: PowerShell gets a UTF-8 BOM so Windows PowerShell 5.1 reads
 * non-ASCII correctly, and bash gets a shebang and explicitly **no** BOM — a
 * BOM before `#!` means the kernel never sees a shebang and the file stops
 * being runnable on its own, which is the reason it is kept.
 *
 * `wx` stays: a call id that collides with one already on disk is a bug worth
 * failing on, not one to overwrite past.
 */
export function materializeScript(path, command, shell = SHELLS.powershell) {
  mkdirSync(dirname(path), { recursive: true });
  const contents = shell?.scriptContents ? shell.scriptContents(command) : command;
  writeFileSync(path, contents, { encoding: 'utf8', flag: 'wx' });
  if (shell?.scriptMode != null) {
    try {
      chmodSync(path, shell.scriptMode);
    } catch {
      // A mode is a convenience — the file is invoked by naming the shell, not
      // by executing it — and a filesystem that will not take one (a mounted
      // share, a Windows path) must not fail a call that is otherwise fine.
    }
  }
  return path;
}

/**
 * The old name, kept because it says PowerShell and three call sites outside
 * this module still read as if that were the only option. Nothing new should
 * use it.
 */
export const materializePowerShellScript = (path, command) =>
  materializeScript(path, command, SHELLS.powershell);

/**
 * Where a call's full output is kept when it is too large to hand back in one
 * message. Same naming as the script that produced it, so the two sit together
 * and a run leaves a readable trail rather than a directory of script files
 * whose output vanished into a chat window.
 */
export function flowOutputPath(directory, callId, jobId, date = new Date()) {
  const root = resolve(directory);
  const suffix = String(jobId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'job';
  return join(root, `${timestamp(date)}-${safeStem(callId)}-${suffix}.output.txt`);
}

/**
 * Write the complete output, whatever is sent back over the wire.
 *
 * Deliberately not `wx` like the script: an output file is derived from the run
 * rather than authored by the model, so a rerun overwriting its own earlier
 * output is correct, and failing the call over it would not be. No BOM — this
 * is read by tooling and by the model, not executed.
 */
export function writeFlowOutput(path, output) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, output ?? '', { encoding: 'utf8' });
  return path;
}
