import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { log } from '../logger.js';

const run = promisify(execFile);

/**
 * What this machine can actually run a model on.
 *
 * Two separate questions, deliberately not merged:
 *
 *   1. Which backends can **llama.cpp** use here? That is the one that decides
 *      whether a local model is fast, and node-llama-cpp answers it.
 *   2. Does the machine have an **NPU**? Increasingly yes, and it is the first
 *      thing someone asks about. But `LlamaGpuType` is `metal | cuda | vulkan
 *      | false` — there is no NPU backend — so an NPU is reported as present
 *      and *unused*, never as "supported". Saying otherwise would promise
 *      acceleration that no code path here can deliver.
 *
 * Probed once, in the background, after the server is listening. `getLlama()`
 * costs about half a second because it enumerates devices, and the agent's
 * other work — Flow, Relay — must not wait on a question about Chat.
 */

let cached = null;
let probing = null;

/**
 * Matches a real NPU, and not the word "Input".
 *
 * The first version was `/NPU|Neural|AI Boost/i`, which matches "I-**npu**-t":
 * every USB input device on the machine came back as an NPU. Hence the word
 * boundaries. Exported so a test can hold that line.
 */
export const NPU_PATTERN = /\bNPU\b|AI Boost|Neural Processor|Neural Engine|Hexagon/i;

/**
 * Windows device names, best effort.
 *
 * Read-only WMI through `execFile` with fixed arguments — no shell, nothing
 * interpolated, so nothing here can become command injection. A failure is a
 * shrug: not knowing the NPU's name costs a line of startup text.
 */
async function windowsDevices() {
  if (process.platform !== 'win32') return [];
  try {
    const { stdout } = await run(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_PnPEntity | Select-Object -ExpandProperty Name',
      ],
      { timeout: 8_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
    return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

async function probe() {
  const result = {
    backends: [],
    selected: null,
    gpuName: null,
    npu: { present: false, name: null, usable: false, why: null },
  };

  try {
    const { getLlama, getLlamaGpuTypes } = await import('node-llama-cpp');
    result.backends = await getLlamaGpuTypes('supported').catch(() => []);
    const llama = await getLlama();
    // `false` means CPU, which is a real answer rather than a missing one.
    result.selected = llama.gpu || 'cpu';
    result.gpuName = llama.getGpuDeviceNames
      ? (await llama.getGpuDeviceNames().catch(() => []))[0] ?? null
      : null;
  } catch (err) {
    result.error = err?.message ?? String(err);
  }

  const devices = await windowsDevices();
  const npu = devices.find((name) => NPU_PATTERN.test(name)) ?? null;
  result.npu = {
    present: Boolean(npu),
    name: npu,
    // Deliberately hard-coded false, and it should stay false until a backend
    // in this dependency can actually target one.
    usable: false,
    why: npu
      ? 'llama.cpp has no NPU backend — this device is idle during inference'
      : null,
  };

  return result;
}

/** The probe result, running it at most once. */
export function accelerators() {
  if (cached) return Promise.resolve(cached);
  probing ??= probe()
    .then((result) => {
      cached = result;
      probing = null;
      return result;
    })
    .catch((err) => {
      probing = null;
      // Never fatal: this is a report about the machine, not a dependency.
      cached = { backends: [], selected: null, gpuName: null, error: String(err?.message ?? err), npu: { present: false, name: null, usable: false, why: null } };
      return cached;
    });
  return probing;
}

/** What has been learned so far, without waiting. Null until the probe lands. */
export function acceleratorsNow() {
  return cached;
}

/** One line for the startup banner, once the probe finishes. */
export async function reportAccelerators(print = log.print) {
  const info = await accelerators();
  if (info.error) {
    print(`  compute: could not probe (${info.error})`);
    return info;
  }

  const where = info.selected === 'cpu'
    ? 'CPU only'
    : `${info.selected}${info.gpuName ? ` (${info.gpuName})` : ''}`;
  const others = info.backends.filter((b) => b !== info.selected);
  print(`  compute: ${where}${others.length ? `   also available: ${others.join(', ')}` : ''}`);

  if (info.npu.present) {
    print(`  NPU:     ${info.npu.name} — present but unused (${info.npu.why})`);
  }
  return info;
}
