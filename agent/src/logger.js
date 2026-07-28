/**
 * Structured line logging. Anything key-shaped is redacted on the way out —
 * the agent holds provider keys and a bearer token, and neither belongs in a
 * log the user might paste into an issue.
 */

// NOTE: `code` is deliberately absent. It was here for the pairing code, but
// it also matches every error code — which made failures log as
// "code":"[redacted]" and hid the one field needed to diagnose them. Secrets
// that happen to be called a "code" must use an explicit name below.
const SECRET_KEYS = /^(token|apikey|api_key|authorization|secret|password|pairing_code|pairingCode|secret_value|access_token|refresh_token)$/i;
const SECRET_SHAPED = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|Bearer\s+[A-Za-z0-9._~+/-]{8,})/g;

export function redact(value, depth = 0) {
  if (depth > 6) return '[deep]';
  if (typeof value === 'string') return value.replace(SECRET_SHAPED, '[redacted]');
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEYS.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function emit(level, msg, fields) {
  const line = { ts: new Date().toISOString(), level, msg, ...redact(fields ?? {}) };
  const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  stream.write(`${JSON.stringify(line)}\n`);
}

export const log = {
  info: (msg, fields) => emit('info', msg, fields),
  warn: (msg, fields) => emit('warn', msg, fields),
  error: (msg, fields) => emit('error', msg, fields),
  // Plain human-readable output for startup banners — not a log line.
  print: (text) => process.stdout.write(`${text}\n`),
};
