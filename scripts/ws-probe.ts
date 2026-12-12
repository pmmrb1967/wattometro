// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The outbound WebSocket test (docs/shelly.md, «Teste do WebSocket de saída»),
 * from this computer on the home network:
 *
 *   pnpm ws-probe setup --host 192.168.1.57 [--path]   point the plug's Ws at the probe
 *   pnpm ws-probe device --host 192.168.1.57           Ws state and memory on the plug
 *   pnpm ws-probe off --host 192.168.1.57              turn the plug's Ws off again
 *   pnpm ws-probe reboot --host 192.168.1.57           restart it (asks nothing: only when agreed)
 *   pnpm ws-probe stats                                what the probe counted
 *   pnpm ws-probe switch on|off                        Switch.Set over the socket
 *
 * Reads SHELLY_PASSWORD, WS_PROBE_URL, WS_PROBE_TOKEN and WS_PROBE_ADMIN from
 * .env. --path puts the token in the path (/ws/<token>) instead of the query.
 * Never reboots the plug: when the Shelly says a restart is needed, it says so.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv, shellyRpc } from './shelly/rpc';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const envPath = resolve('.env');
const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
const need = (name: string) => env[name] || fail(`Set ${name} in .env.`);
const [command, ...rest] = process.argv.slice(2);
const flag = (name: string) => rest.includes(name);
const option = (name: string) => {
  const at = rest.indexOf(name);
  return at >= 0 ? rest[at + 1] : undefined;
};
const show = (label: string, value: unknown) => console.log(label, JSON.stringify(value, null, 2));

async function probe(path: string, init?: RequestInit): Promise<void> {
  const response = await fetch(`${need('WS_PROBE_URL')}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${need('WS_PROBE_ADMIN')}`,
      'content-type': 'application/json',
    },
  });
  console.log(response.status, await response.text());
}

function device() {
  const host = option('--host') ?? fail('Pass --host <ip of the plug>.');
  return shellyRpc(host, env.SHELLY_PASSWORD || undefined);
}

async function deviceState(rpc: ReturnType<typeof device>) {
  show('Ws.GetStatus', await rpc('Ws.GetStatus'));
  const sys = (await rpc('Sys.GetStatus')) as Record<string, unknown>;
  show('memory', {
    ram_size: sys.ram_size,
    ram_free: sys.ram_free,
    ram_min_free: sys.ram_min_free,
  });
  show(
    'Script.GetStatus',
    await rpc('Script.GetStatus', { id: 1 }).catch((e: unknown) => String(e)),
  );
}

switch (command) {
  case 'setup': {
    const rpc = device();
    show('Ws.GetConfig (before)', await rpc('Ws.GetConfig'));
    show(
      'Switch.GetConfig initial_state',
      ((await rpc('Switch.GetConfig', { id: 0 })) as Record<string, unknown>).initial_state,
    );
    const base = need('WS_PROBE_URL').replace(/^https:/, 'wss:');
    const token = encodeURIComponent(need('WS_PROBE_TOKEN'));
    const server = flag('--path') ? `${base}/ws/${token}` : `${base}/ws?token=${token}`;
    show(
      'Ws.SetConfig',
      await rpc('Ws.SetConfig', { config: { enable: true, server, ssl_ca: 'ca.pem' } }),
    );
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const status = (await rpc('Ws.GetStatus')) as { connected?: boolean };
      if (status.connected) {
        console.log('Connected.');
        break;
      }
      if (i === 9)
        console.log('Not connected after 20 s: the plug may need a restart (ask first).');
    }
    await deviceState(rpc);
    break;
  }
  case 'device':
    await deviceState(device());
    break;
  case 'reboot': {
    // Only when asked: the relay comes back as Switch initial_state says.
    const rpc = device();
    show('Switch before', await rpc('Switch.GetStatus', { id: 0 }));
    await rpc('Shelly.Reboot');
    const start = Date.now();
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const ws = (await rpc('Ws.GetStatus').catch(() => null)) as { connected?: boolean } | null;
      if (ws?.connected) {
        console.log(`Ws connected ${(Date.now() - start) / 1000} s after the reboot.`);
        break;
      }
      if (Date.now() - start > 90_000) {
        console.log('Ws not connected 90 s after the reboot.');
        break;
      }
    }
    show('Switch after', await rpc('Switch.GetStatus', { id: 0 }));
    break;
  }
  case 'off': {
    const rpc = device();
    show('Ws.SetConfig', await rpc('Ws.SetConfig', { config: { enable: false } }));
    show('Ws.GetStatus', await rpc('Ws.GetStatus'));
    break;
  }
  case 'stats':
    await probe('/stats');
    break;
  case 'switch': {
    const on =
      rest[0] === 'on' ? true : rest[0] === 'off' ? false : fail('pnpm ws-probe switch on|off');
    await probe('/switch', { method: 'POST', body: JSON.stringify({ on }) });
    break;
  }
  default:
    fail('pnpm ws-probe setup|device|off --host <ip> | stats | switch on|off');
}
