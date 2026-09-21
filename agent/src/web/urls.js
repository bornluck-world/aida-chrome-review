import { networkInterfaces } from 'node:os';

/**
 * Where a browser can open the web panel. Loopback always; with every
 * interface bound, each IPv4 address as well, and a Tailscale one named as
 * such (100.64.0.0/10 is the CGNAT block Tailscale hands out) since that is
 * the one people are looking for.
 */
export function webPanelUrls({ host, port }, interfaces = networkInterfaces()) {
  const urls = [{ url: `http://127.0.0.1:${port}/`, label: 'this computer' }];
  if (host !== '0.0.0.0') return urls;
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== 'IPv4' && entry.family !== 4) continue;
      const [a, b] = entry.address.split('.').map(Number);
      const tailscale = a === 100 && b >= 64 && b <= 127;
      urls.push({ url: `http://${entry.address}:${port}/`, label: tailscale ? 'tailscale' : name });
    }
  }
  return urls;
}
