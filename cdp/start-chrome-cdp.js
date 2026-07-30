import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extraArgs = process.argv.slice(2).join(' ');

/** Chrome ignores --load-extension now; load via CDP once the port is up. */
function loadExtension() {
  const loader = path.join(__dirname, 'load-extension.mjs');
  try {
    execSync(`node "${loader}"`, { stdio: 'inherit' });
  } catch {
    console.error('Extension load failed — is Chrome up with the debug port open?');
  }
}

if (process.platform === 'win32') {
  const psScript = path.join(__dirname, 'start-chrome-cdp.ps1');
  execSync(`powershell -ExecutionPolicy Bypass -File "${psScript}" ${extraArgs}`, { stdio: 'inherit' });
  loadExtension();
} else {
  console.log('Starting Chrome in CDP mode...');
  // Mac / Linux fallback
  const port = process.env.CHROME_PORT || 19222;
  try {
    execSync('pkill -f chrome', { stdio: 'ignore' });
  } catch {}
  execSync(`google-chrome --remote-debugging-port=${port} --remote-debugging-address=127.0.0.1 about:blank &`, { stdio: 'ignore' });
  setTimeout(loadExtension, 4000);
}
