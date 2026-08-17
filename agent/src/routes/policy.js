import { Router } from 'express';
import { effectiveMode } from '../shell/policy.js';
import { persistShellMode } from '../config.js';
import { log } from '../logger.js';

/**
 * The shell ceiling, readable and settable from the panel.
 *
 * It was already settable — by editing `config.json` and restarting the agent.
 * That is a fine way to configure a machine and a poor way to answer "why is
 * this asking me to approve every command?", which is a question people have
 * while they are looking at the approval card.
 *
 * Two fields, because two things are being asked:
 *
 *   `shellMode`        a model running in this process, on weights on this disk
 *   `hostedShellMode`  a vendor's model, composing commands from a prompt
 *
 * They are separate on purpose ([D72](../../SUMMARIZE.md#d72)) and the clamp
 * between them is not negotiable here: hosted can never be more permissive than
 * local. Raising hosted to `auto` while local is `approve` is not refused — it
 * is *stored* and reported as clamped, because the alternative is a dropdown
 * that silently rejects the thing you picked.
 */

const MODES = ['off', 'approve', 'allowlist', 'auto'];

const FIELDS = {
  local: 'shellMode',
  hosted: 'hostedShellMode',
  web: 'webShellMode',
  mcp: 'mcpShellMode',
};

/** What each mode will actually do, in the words the panel shows. */
export const MODE_NOTES = {
  off: 'nothing runs',
  approve: 'every command asks first',
  allowlist: 'matching commands run; the rest ask',
  auto: 'every command runs unattended',
};

export function policyRoutes(ctx) {
  const router = Router();

  const view = () => ({
    modes: MODES,
    notes: MODE_NOTES,
    shellMode: ctx.config.shellMode,
    hostedShellMode: ctx.config.hostedShellMode,
    webShellMode: ctx.config.webShellMode,
    mcpShellMode: ctx.config.mcpShellMode,
    // What each origin resolves to once the clamp is applied. The panel shows
    // *this*, not the stored value: a hosted setting of `auto` under a local
    // `approve` means "asks", and a dropdown reading `auto` in that state would
    // be lying about what the next command will do.
    effective: {
      local: effectiveMode(ctx.config, 'local'),
      hosted: effectiveMode(ctx.config, 'hosted'),
    },
    allowlist: (ctx.config.allowlist ?? []).length,
  });

  router.get('/policy/shell', (_req, res) => res.json(view()));

  router.post('/policy/shell', (req, res) => {
    const { origin, mode } = req.body ?? {};
    const field = FIELDS[origin];
    if (!field) {
      return res.status(400).json({
        error: 'invalid_request',
        detail: `origin must be one of ${Object.keys(FIELDS).join(', ')}`,
      });
    }
    if (!MODES.includes(mode)) {
      return res.status(400).json({
        error: 'invalid_request',
        detail: `mode must be one of ${MODES.join(', ')}`,
      });
    }

    // Effective immediately: `createPolicy` closes over this object and reads
    // it at decide time, so the next command answers to the new ceiling
    // without a restart.
    ctx.config[field] = mode;

    let persisted = true;
    try {
      persistShellMode({ field, mode, configFile: ctx.config.configFile });
    } catch (err) {
      persisted = false;
      log.warn('shell_mode_not_persisted', { field, message: err?.message });
    }

    // Loud, and at `warn` for the two that let commands run unattended. This is
    // the single most consequential setting in AIDA and the audit log should
    // show when it moved, not just what it was.
    const loud = mode === 'auto' || mode === 'allowlist';
    log[loud ? 'warn' : 'info']('shell_mode_changed', { field, mode, persisted });

    res.json({ ...view(), persisted });
  });

  return router;
}
