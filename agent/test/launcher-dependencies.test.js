import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * The launchers' "has npm install run?" check names every runtime dependency.
 *
 * Both start scripts skip `npm install` when a list of packages is already on
 * disk. The list is a proxy, and a proxy that misses a dependency makes a stale
 * checkout look ready: `ws` arrived with the socket work and was left off, so a
 * machine that had installed before that pull skipped the install and the
 * agent then failed to start on a missing module, several steps from the cause.
 */

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const deps = Object.keys(JSON.parse(read('../package.json')).dependencies ?? {});

test('the Windows launcher checks for every agent dependency', () => {
  const ps1 = read('../../cdp/start-aida.ps1');
  const list = ps1.match(/\$requiredPackages = @\(([\s\S]*?)\n\)/)?.[1] ?? '';
  assert.ok(list, 'the list is where the launcher keeps it');
  for (const name of deps) {
    const path = `node_modules\\${name.replace('/', '\\')}\\package.json`;
    assert.ok(list.includes(path), `start-aida.ps1 does not check for ${name}`);
  }
});

test('the POSIX launcher checks for every agent dependency', () => {
  const sh = read('../../cdp/start-aida.sh');
  const list = sh.match(/^REQUIRED=\(([\s\S]*?)^\)/m)?.[1] ?? '';
  assert.ok(list, 'the list is where the launcher keeps it');
  for (const name of deps) {
    assert.ok(list.includes(`/node_modules/${name}/package.json`), `start-aida.sh does not check for ${name}`);
  }
});
