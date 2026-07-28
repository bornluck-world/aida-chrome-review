import { log } from '../logger.js';

export function notFound(req, res) {
  res.status(404).json({ error: 'not_found' });
}

/**
 * Terminal error handler. Never leaks a stack or anything key-shaped to the
 * client — the detail goes to the log, the caller gets a code.
 */
export function errorHandler() {
  // eslint-disable-next-line no-unused-vars -- express identifies this by arity
  return function onError(err, req, res, next) {
    const status = Number.isInteger(err.status) ? err.status : 500;
    if (status >= 500) {
      log.error('unhandled_error', { path: req.path, message: err.message, stack: err.stack });
    } else {
      log.warn('request_rejected', { path: req.path, status, message: err.message });
    }

    // Don't label a client error `internal_error` — body-parser rejections in
    // particular arrive with a 400 status but no `code`, and reporting them as
    // server faults sends people debugging the wrong side.
    const code = err.code ?? err.type ?? (status >= 500 ? 'internal_error' : 'bad_request');
    res.status(status).json({ error: code });
  };
}
