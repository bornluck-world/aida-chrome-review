import { CdpSession, browserSocketUrl } from './cdp.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Load the AIDA extension into a CDP-controlled Chrome.
 *
 * `--load-extension` was removed from Chrome and is now silently ignored —
 * no error, the extension just never appears. `Extensions.loadUnpacked` is
 * the supported replacement.
 *
 * The path must use forward slashes; a Windows backslash path is rejected
 * with "File path cannot be resolved".
 */
const here = dirname(fileURLToPath(import.meta.url));
const extensionPath = resolve(process.argv[2] ?? join(here, '..', 'extension')).replace(/\\/g, '/');

const session = await CdpSession.connect(await browserSocketUrl());
try {
  const { id } = await session.send('Extensions.loadUnpacked', { path: extensionPath });
  console.log(`extension loaded: ${id}`);
  console.log(`  from    ${extensionPath}`);
  console.log(`  options chrome-extension://${id}/options/index.html`);
} catch (err) {
  console.error(`failed to load extension: ${err.message}`);
  console.error(`  path tried: ${extensionPath}`);
  process.exitCode = 1;
} finally {
  session.close();
}
