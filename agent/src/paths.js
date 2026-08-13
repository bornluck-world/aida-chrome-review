import { fileURLToPath } from 'node:url';

/**
 * The repository root.
 *
 * Its own module so that `config.js` and `providers/model-store.js` can both
 * have it without importing each other. They nearly did: the model store needs
 * the root to find `models/`, and config needs the model catalog for its
 * zero-config path — a cycle that top-level `await` turns from a smell into a
 * deadlock. A constant with no dependencies of its own cannot participate in
 * one.
 *
 * `config.js` re-exports it, so nothing that already imports it from there has
 * to change.
 */
export const REPOSITORY_ROOT = fileURLToPath(new URL('../../', import.meta.url));
