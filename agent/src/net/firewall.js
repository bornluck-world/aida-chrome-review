import { execFile } from 'node:child_process';

import { NETWORK_BLOCKS, parseEntry } from './addresses.js';

/**
 * The firewall for Incoming's port (D588).
 *
 * Windows: a rule needs an administrator, so the agent asks Windows to run
 * one command elevated and Windows shows its own prompt; nothing changes
 * without that Yes. The rule is narrow: inbound TCP on the port, only from
 * the whitelist, only on Private networks, only for the `node.exe` the agent
 * runs on, in the group `AIDA`, found again by that group. Reading the rules
 * needs no administrator.
 *
 * macOS: the Application Firewall allows programs, not ports; the page reads
 * its state, and Allow node asks macOS (its own password prompt) to let
 * `node` in. Linux: nothing is changed; the page shows the line to run.
 *
 * Every command goes through `run`, which tests replace: no test or probe
 * raises a prompt or touches a firewall. Under `node --test` the real one
 * refuses to run at all.
 */

export const RULE_GROUP = 'AIDA';
export const ruleName = (port) => `AIDA proxy (${port})`;

const SOCKETFILTERFW = '/usr/libexec/ApplicationFirewall/socketfilterfw';

/** The real runner: `{ code, stdout, stderr }`. */
export function realRun(file, args, { timeoutMs = 60_000 } = {}) {
  if (process.env.NODE_TEST_CONTEXT) {
    return Promise.resolve({ code: -1, stdout: '', stderr: 'refused under node --test' });
  }
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

const encoded = (script) => Buffer.from(script, 'utf16le').toString('base64');
const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** The whitelist as Windows writes `-RemoteAddress`: `network` as the private blocks, `*` as `Any`. */
export function windowsRemote(whitelist) {
  const out = [];
  for (const line of Array.isArray(whitelist) ? whitelist : []) {
    const entry = parseEntry(line);
    if (!entry) continue;
    if (entry.kind === 'any') return ['Any'];
    if (entry.kind === 'network') out.push(...NETWORK_BLOCKS);
    else if (entry.kind === 'ip') out.push(entry.ip);
    else if (entry.kind === 'cidr') out.push(`${entry.ip}/${entry.bits}`);
    else if (entry.kind === 'range') out.push(`${entry.from}-${entry.to}`);
  }
  return [...new Set(out)];
}

/** The script that makes the rule (run elevated): the group's old proxy rule removed, the new one added. */
export function addRuleScript({ port, whitelist, program }) {
  const remote = windowsRemote(whitelist);
  return [
    `Get-NetFirewallRule -Group ${psQuote(RULE_GROUP)} -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'AIDA proxy (*' } | Remove-NetFirewallRule`,
    `New-NetFirewallRule -DisplayName ${psQuote(ruleName(port))} -Group ${psQuote(RULE_GROUP)} -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${Number(port)} -RemoteAddress ${remote.length ? remote.map(psQuote).join(',') : psQuote('127.0.0.1')} -Profile Private -Program ${psQuote(program)} | Out-Null`,
  ].join('; ');
}

export function removeRuleScript() {
  return `Get-NetFirewallRule -Group ${psQuote(RULE_GROUP)} -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'AIDA proxy (*' } | Remove-NetFirewallRule`;
}

/** The read (no administrator): AIDA's rules, the rules on this `node.exe`, and the networks' categories. */
export function statusScript(program) {
  return `$ErrorActionPreference='SilentlyContinue';
$ours = @(Get-NetFirewallRule -Group ${psQuote(RULE_GROUP)} | Where-Object { $_.DisplayName -like 'AIDA proxy (*' } | ForEach-Object {
  $p = $_ | Get-NetFirewallPortFilter; $a = $_ | Get-NetFirewallAddressFilter; $g = $_ | Get-NetFirewallApplicationFilter
  [pscustomobject]@{ name = $_.DisplayName; enabled = "$($_.Enabled)"; action = "$($_.Action)"; profile = "$($_.Profile)"; port = "$($p.LocalPort)"; remote = @($a.RemoteAddress); program = "$($g.Program)" } })
$node = @(Get-NetFirewallApplicationFilter -Program ${psQuote(program)} | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and "$($_.Enabled)" -eq 'True' } | ForEach-Object {
  $p = $_ | Get-NetFirewallPortFilter
  [pscustomobject]@{ name = $_.DisplayName; action = "$($_.Action)"; profile = "$($_.Profile)"; port = "$($p.LocalPort)"; protocol = "$($p.Protocol)" } })
$nets = @(Get-NetConnectionProfile | ForEach-Object { "$($_.NetworkCategory)" })
[pscustomobject]@{ ours = $ours; node = $node; networks = $nets } | ConvertTo-Json -Depth 4 -Compress`;
}

const covers = (profile, which) => /any/i.test(profile) || new RegExp(which, 'i').test(profile);

/**
 * What the page says about Windows' firewall, from the read: `{ state, text, action }`,
 * `action` the button it offers (`add`, `update`, `remove` or none).
 */
export function windowsLine(read, { port, whitelist }) {
  const ours = (read?.ours ?? []).filter((r) => /true/i.test(r.enabled));
  const node = read?.node ?? [];
  const networks = read?.networks ?? [];
  const lines = [];
  if (networks.length && networks.every((n) => /public/i.test(n))) {
    lines.push({ state: 'public', text: 'This network is Public: the rule is for Private networks only. Mark it Private in Windows\' network settings.' });
  }
  const blocked = node.find((r) => /block/i.test(r.action) && covers(r.profile, 'private'));
  if (blocked) {
    lines.push({ state: 'blocked', text: '`node.exe` is blocked on Private networks (a Cancel on Windows\' prompt): a block wins over any allow, so the rule cannot open it. Remove the block in Windows Defender Firewall → Allowed apps.' });
  }
  const want = windowsRemote(whitelist).map((a) => a.toLowerCase()).sort();
  const rule = ours.find((r) => String(r.port) === String(port));
  if (rule) {
    const has = (Array.isArray(rule.remote) ? rule.remote : [rule.remote]).map((a) => String(a).toLowerCase()).sort();
    const same = JSON.stringify(has) === JSON.stringify(want)
      || (want[0] === 'any' && has[0] === 'any');
    lines.push(same
      ? { state: 'ours', text: `Open to the whitelist on Private networks (rule "${ruleName(port)}").`, action: 'remove' }
      : { state: 'stale', text: 'The rule is for an older whitelist.', action: 'update' });
  } else if (ours.length) {
    lines.push({ state: 'stale', text: `The rule is for another port (${ours[0].port}).`, action: 'update' });
  } else {
    const everywhere = node.find((r) => /allow/i.test(r.action) && /^any$/i.test(r.port || 'Any') && covers(r.profile, 'private'));
    lines.push(everywhere
      ? { state: 'node_allowed', text: `\`node.exe\` is allowed on every port (from an earlier prompt): ${port} is open without AIDA's rule; AIDA's own lists still decide who is served.`, action: 'add' }
      : { state: 'none', text: 'No rule: connections may be dropped.', action: 'add' });
  }
  return lines;
}

/** What the page says about macOS' Application Firewall, from `socketfilterfw`'s answers. */
export function macLine({ global = '', blockAll = '', signed = '', app = '' } = {}) {
  if (/disabled|state = 0/i.test(global)) {
    return [{ state: 'off', text: 'macOS firewall is off: the port is reachable on the network; AIDA\'s whitelist and blacklist decide who is served.' }];
  }
  if (/block all[\s\S]*enabled|blockall[\s\S]*enabled|set to enabled/i.test(blockAll)) {
    return [{ state: 'block_all', text: 'macOS firewall blocks all incoming connections: no program can be let in while that is on. Turn it off in System Settings → Network → Firewall → Options.' }];
  }
  if (/is blocked/i.test(app)) {
    return [{ state: 'blocked', text: 'macOS firewall blocks `node`.', action: 'allow' }];
  }
  if (/permitted/i.test(app) || /downloaded signed software enabled/i.test(signed)) {
    return [{ state: 'allowed', text: 'macOS firewall is on and lets `node` in.' }];
  }
  return [{ state: 'ask', text: 'macOS firewall is on: macOS asks once whether `node` may accept incoming connections.', action: 'allow' }];
}

/** Linux: the line to run, for the firewall whose command is found. */
export function linuxLines({ ufw = false, firewalld = false, port, whitelist }) {
  const blocks = windowsRemote(whitelist);
  const any = blocks[0] === 'Any';
  const spans = blocks.filter((b) => !b.includes('-'));
  if (ufw) {
    return [{ state: 'linux', text: 'Run, for ufw:', commands: any ? [`sudo ufw allow ${port}/tcp`] : spans.map((b) => `sudo ufw allow from ${b} to any port ${port} proto tcp`) }];
  }
  if (firewalld) {
    return [{
      state: 'linux',
      text: 'Run, for firewalld:',
      commands: [
        ...(any ? [`sudo firewall-cmd --permanent --add-port=${port}/tcp`] : spans.map((b) => `sudo firewall-cmd --permanent --add-rich-rule='rule family=${b.includes(':') ? 'ipv6' : 'ipv4'} source address=${b} port port=${port} protocol=tcp accept'`)),
        'sudo firewall-cmd --reload',
      ],
    }];
  }
  return [{ state: 'linux', text: 'AIDA changes no firewall on Linux: allow TCP port ' + port + ' from the whitelist in yours.' }];
}

/**
 * @param {object} [options]
 * @param {(file, args, opts) => Promise<{code, stdout, stderr}>} [options.run] the seam
 * @param {string} [options.platform]
 * @param {string} [options.program] the `node` the agent runs on
 */
export function createFirewall({ run = realRun, platform = process.platform, program = process.execPath } = {}) {
  const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(script)]);
  /** Windows' own prompt: Start-Process -Verb RunAs; No answers 1223. */
  const elevated = async (script) => {
    const outer = `try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded(script)}'; exit $p.ExitCode } catch { exit 1223 }`;
    const r = await ps(outer);
    if (r.code === 0) return { ok: true };
    if (r.code === 1223) return { ok: false, declined: true, detail: 'Windows\' prompt was answered No: the proxy still runs, and the firewall may drop connections.' };
    return { ok: false, detail: `The firewall command failed (${r.code}).` };
  };

  return {
    platform,
    /** The status lines for the page. */
    async status({ port, whitelist }) {
      if (platform === 'win32') {
        const r = await ps(statusScript(program));
        if (r.code !== 0) return [{ state: 'unknown', text: 'Could not read Windows\' firewall.' }];
        let read = null;
        try { read = JSON.parse(r.stdout || '{}'); } catch { read = null; }
        if (!read) return [{ state: 'unknown', text: 'Could not read Windows\' firewall.' }];
        const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []);
        return windowsLine({ ours: arr(read.ours), node: arr(read.node), networks: arr(read.networks) }, { port, whitelist });
      }
      if (platform === 'darwin') {
        const ask = async (...args) => (await run(SOCKETFILTERFW, args)).stdout;
        return macLine({
          global: await ask('--getglobalstate'),
          blockAll: await ask('--getblockall'),
          signed: await ask('--getallowsigned'),
          app: await ask('--getappblocked', program),
        });
      }
      const has = async (name) => (await run('sh', ['-c', `command -v ${name}`])).code === 0;
      return linuxLines({ ufw: await has('ufw'), firewalld: await has('firewall-cmd'), port, whitelist });
    },
    /** Make or replace the rule (Windows), or let `node` in (macOS): the system's own prompt. */
    async add({ port, whitelist }) {
      if (platform === 'win32') return elevated(addRuleScript({ port, whitelist, program }));
      if (platform === 'darwin') {
        const cmd = `${SOCKETFILTERFW} --add '${program}'; ${SOCKETFILTERFW} --unblockapp '${program}'`;
        const r = await run('osascript', ['-e', `do shell script "${cmd.replace(/"/g, '\\"')}" with administrator privileges`]);
        if (r.code === 0) return { ok: true };
        return { ok: false, declined: /cancel/i.test(r.stderr), detail: /cancel/i.test(r.stderr) ? 'macOS\' prompt was cancelled: the proxy still runs, and the firewall may block `node`.' : 'Could not change macOS\' firewall.' };
      }
      return { ok: false, detail: 'AIDA changes no firewall on Linux.' };
    },
    async remove() {
      if (platform === 'win32') return elevated(removeRuleScript());
      return { ok: true };
    },
  };
}
