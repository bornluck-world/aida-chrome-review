import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extraArgs = process.argv.slice(2).join(' ');

if (process.platform === 'win32') {
  const psScript = path.join(__dirname, 'start-chrome-cdp.ps1');
  execSync(`powershell -ExecutionPolicy Bypass -File "${psScript}" ${extraArgs}`, { stdio: 'inherit' });
} else {
  console.log('Starting Chrome in CDP mode...');
  // Mac / Linux fallback
  const extensionPath = path.resolve(__dirname, '../extension');
  const port = process.env.CHROME_PORT || 9222;
  try {
    execSync('pkill -f chrome', { stdio: 'ignore' });
  } catch {}
  execSync(`google-chrome --remote-debugging-port=${port} --load-extension="${extensionPath}" chrome://extensions &`, { stdio: 'ignore' });
}
