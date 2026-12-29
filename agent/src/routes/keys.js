import { Router } from 'express';

import {
  listKeys, readKey, writeKey, removeKey, publicKey, keyIdFrom, cleanKeyLabel, cleanSecret,
  labelTaken, fetchKeyModels, cleanVendor, vendorOfKey, TYPE_OF_VENDOR, tickableIds,
} from '../providers/api-keys.js';
import { selectedModels, setSelectedModels } from '../providers/selection.js';
import { aidaHome } from '../config.js';
import { log } from '../logger.js';

/**
 * Model → Keys (D379): OpenAI Platform keys, Google AI Studio keys (D380) and
 * OpenRouter keys (D416), as many as you like.
 *
 * Each one is checked with `GET /v1/models` before it is kept — that call is
 * free and is the list of what the key can call — and becomes the provider
 * `<vendor>-<slug>`, kept in `.aida/keys/<vendor>-<slug>.json` (D381). Nothing here ever answers with the key: `publicKey` carries
 * its last four characters.
 */
export function keyRoutes(ctx) {
  const router = Router();
  const home = () => ctx.config.home ?? aidaHome();
  const fetchImpl = (...args) => (ctx.fetchImpl ?? globalThis.fetch)(...args);
  const shown = (record) => publicKey(record, { selected: selectedModels(record.id, { home: home() }) });
  const refuse = (res, status, err) => res.status(status).json({ error: err.code ?? 'invalid_request', detail: err.message });

  router.get('/keys', (req, res) => {
    res.json({ keys: listKeys({ home: home() }).map(shown) });
  });

  router.post('/keys', async (req, res) => {
    let label;
    let key;
    let vendor;
    try {
      vendor = cleanVendor(req.body?.vendor);
      label = cleanKeyLabel(req.body?.label);
      key = cleanSecret(req.body?.key, vendor);
    } catch (err) {
      return refuse(res, 400, err);
    }
    const records = listKeys({ home: home() });
    if (labelTaken(label, records)) {
      return res.status(409).json({ error: 'label_taken', detail: `Another key is already called "${label}".` });
    }
    if (records.some((r) => r.key === key)) {
      return res.status(409).json({ error: 'key_exists', detail: 'This key is already added.' });
    }
    let models;
    // An OpenRouter key's credit, read by the same check (D660).
    const meta = {};
    try {
      models = await fetchKeyModels(key, { vendor, fetchImpl, meta });
    } catch (err) {
      return refuse(res, err.code === 'key_refused' ? 400 : 502, err);
    }
    const taken = new Set([...records.map((r) => r.id), ...Object.keys(ctx.config.providers ?? {})]);
    const now = Date.now();
    const record = writeKey({
      id: keyIdFrom(label, vendor, taken),
      label,
      vendor,
      key,
      addedAt: now,
      checkedAt: now,
      status: 'ok',
      fast: false,
      models,
      ...(meta.credit ? { credit: meta.credit } : {}),
    }, { home: home() });
    ctx.providers?.reload?.(record.id);
    log.info('apikey_added', { id: record.id, vendor, type: TYPE_OF_VENDOR[vendor], models: models.length });
    res.status(201).json({ key: shown(record) });
  });

  /**
   * Rename, replace the secret, switch Fast, switch it on or off (D589), or
   * switch a Google key's AI Studio logging (D383). A new secret is checked first. The picture model is not
   * chosen here any more (D385): it is a tick on the card, or a chat's Settings.
   */
  router.put('/keys/:id', async (req, res) => {
    const record = readKey(req.params.id, { home: home() });
    if (!record) return res.status(404).json({ error: 'not_found', detail: 'No such key.' });
    const next = { ...record };
    // Chosen on the card before D385; ticks and a chat's Settings decide now.
    delete next.imageModel;
    try {
      if (req.body?.label !== undefined) {
        next.label = cleanKeyLabel(req.body.label);
        if (labelTaken(next.label, listKeys({ home: home() }), record.id)) {
          return res.status(409).json({ error: 'label_taken', detail: `Another key is already called "${next.label}".` });
        }
      }
      if (req.body?.fast !== undefined) {
        if (typeof req.body.fast !== 'boolean') throw Object.assign(new Error('fast is true or false.'), { code: 'invalid_request' });
        next.fast = req.body.fast;
        // A tier seen before the switch moved says nothing about the next turn.
        delete next.lastServiceTier;
      }
      // Enabled (D589): off, the key is not offered and answers nothing, as
      // a subscription account switched off on its card (D496, D550). Its
      // ticks, Fast and models are kept.
      if (req.body?.enabled !== undefined) {
        if (typeof req.body.enabled !== 'boolean') throw Object.assign(new Error('enabled is true or false.'), { code: 'invalid_request' });
        if (req.body.enabled) delete next.disabled;
        else next.disabled = true;
      }
      if (req.body?.projectLogs !== undefined) {
        if (typeof req.body.projectLogs !== 'boolean') throw Object.assign(new Error('projectLogs is true or false.'), { code: 'invalid_request' });
        if (vendorOfKey(record) !== 'google') throw Object.assign(new Error('AI Studio logging is a Google key\'s switch.'), { code: 'invalid_request' });
        next.projectLogs = req.body.projectLogs;
      }
      if (req.body?.imageModel !== undefined) {
        throw Object.assign(new Error('A key\'s picture model is the first picture model ticked on it, or the one a chat chooses in its Settings.'), { code: 'invalid_request' });
      }
      if (req.body?.key !== undefined) next.key = cleanSecret(req.body.key, vendorOfKey(record));
    } catch (err) {
      return refuse(res, 400, err);
    }
    if (next.key !== record.key) {
      try {
        const meta = {};
        next.models = await fetchKeyModels(next.key, { vendor: vendorOfKey(record), fetchImpl, meta });
        if (meta.credit) next.credit = meta.credit;
        else delete next.credit;
      } catch (err) {
        return refuse(res, err.code === 'key_refused' ? 400 : 502, err);
      }
      next.checkedAt = Date.now();
      next.status = 'ok';
      next.detail = null;
    }
    writeKey(next, { home: home() });
    ctx.providers?.reload?.(record.id);
    log.info('apikey_updated', {
      id: record.id, renamed: next.label !== record.label, replaced: next.key !== record.key, fast: next.fast === true,
      enabled: next.disabled !== true,
      projectLogs: next.projectLogs === true,
    });
    res.json({ key: shown(next) });
  });

  /**
   * List the key's models again. A refusal is kept on the record and shown
   * on its card, not answered as a failure: the key is still there to replace.
   */
  router.post('/keys/:id/refetch', async (req, res) => {
    const record = readKey(req.params.id, { home: home() });
    if (!record) return res.status(404).json({ error: 'not_found', detail: 'No such key.' });
    const next = { ...record, checkedAt: Date.now() };
    try {
      const meta = {};
      next.models = await fetchKeyModels(record.key, { vendor: vendorOfKey(record), fetchImpl, meta });
      if (meta.credit) next.credit = meta.credit;
      next.status = 'ok';
      next.detail = null;
    } catch (err) {
      if (err.code !== 'key_refused') return refuse(res, 502, err);
      next.status = 'refused';
      next.detail = err.message;
    }
    writeKey(next, { home: home() });
    res.json({ key: shown(next) });
  });

  /** Which of the key's models are offered in Chat. Only ones it lists. */
  router.put('/keys/:id/models', (req, res) => {
    const record = readKey(req.params.id, { home: home() });
    if (!record) return res.status(404).json({ error: 'not_found', detail: 'No such key.' });
    const models = req.body?.models;
    if (!Array.isArray(models) || models.some((m) => typeof m !== 'string')) {
      return res.status(400).json({ error: 'invalid_request', detail: 'models is a list of model ids.' });
    }
    // On OpenRouter only a picture model or a text-only one (D416).
    const listed = tickableIds(record);
    const selected = setSelectedModels(record.id, models.filter((m) => listed.has(m)), { home: home() });
    res.json({ selected });
  });

  router.delete('/keys/:id', (req, res) => {
    const record = readKey(req.params.id, { home: home() });
    if (!record) return res.status(404).json({ error: 'not_found', detail: 'No such key.' });
    removeKey(record.id, { home: home() });
    setSelectedModels(record.id, [], { home: home() });
    ctx.providers?.forget?.(record.id);
    log.info('apikey_removed', { id: record.id });
    res.json({ removed: record.id });
  });

  return router;
}
