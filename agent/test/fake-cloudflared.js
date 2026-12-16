import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createServer as tcpServer } from 'node:net';

/** Shared by the two tunnel features' tests (D613, D649): none opens a real tunnel. */

export async function freePort() {
  const s = tcpServer();
  const port = await new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  await new Promise((r) => s.close(() => r()));
  return port;
}

/**
 * A cloudflared that prints what the real one does and exits when killed.
 * `say: false` prints nothing (a tunnel that never connects); `die` exits
 * on its own after printing an error.
 */
export function fakeCloudflared({ say = true, die = false } = {}) {
  const spawned = [];
  const spawn = (bin, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => {
      if (child.killed) return true;
      child.killed = true;
      setImmediate(() => child.emit('exit', null, 'SIGTERM'));
      return true;
    };
    spawned.push({ bin, args, env: options.env, child });
    setImmediate(() => {
      if (die) {
        child.stderr.write('ERR failed to request quick Tunnel: 429 Too Many Requests\n');
        setImmediate(() => child.emit('exit', 1, null));
        return;
      }
      if (!say) return;
      if (args.includes('--url')) {
        child.stderr.write('INF Requesting new quick Tunnel on trycloudflare.com...\n');
        child.stderr.write('INF |  https://plain-words-here.trycloudflare.com                    |\n');
      }
      child.stderr.write('INF Registered tunnel connection connIndex=0 location=sin01 protocol=quic\n');
    });
    return child;
  };
  return { spawn, spawned };
}
