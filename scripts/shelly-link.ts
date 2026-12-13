// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Points a plug's outbound WebSocket at the app's fast channel (docs/shelly.md,
 * "Canal rápido"), then restarts it once if the firmware asks (it does for a
 * new server) and waits until it is connected. The script on the plug is not
 * touched. The relay stays as it was on a restart by software (checked on
 * 2026-12-12); it is shown before and after.
 *
 *   pnpm shelly:link --host <ip> --url-var <VAR>    # VAR in .env: the address from
 *                                                   # Definições › Dispositivos › Canal rápido
 *   pnpm shelly:link --host <ip> --status           # what the plug says, nothing changed
 *
 * Reads SHELLY_PASSWORD from .env. The address carries the token: it is never printed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv, shellyRpc } from './shelly/rpc';

const args = process.argv.slice(2);
const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};
const option = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const envPath = resolve('.env');
const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
const host = option('--host') ?? fail('Usage: pnpm shelly:link --host <ip> --url-var <VAR>');
const rpc = shellyRpc(host, env.SHELLY_PASSWORD || undefined);

/** The address without its token. */
const hidden = (server: unknown) =>
  typeof server === 'string' ? server.replace(/token=[^&]*/, 'token=<…>') : server;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function relay(): Promise<boolean | null> {
  const status = (await rpc('Switch.GetStatus', { id: 0 }).catch(() => null)) as {
    output?: boolean;
  } | null;
  return status?.output ?? null;
}

async function status() {
  const config = (await rpc('Ws.GetConfig')) as { enable?: boolean; server?: string };
  const ws = (await rpc('Ws.GetStatus')) as { connected?: boolean };
  console.log('Ws:', { enable: config.enable, server: hidden(config.server), ...ws });
  console.log('Relay on:', await relay());
}

async function waitConnected(seconds: number): Promise<number | null> {
  const start = Date.now();
  while (Date.now() - start < seconds * 1000) {
    await sleep(2000);
    const ws = (await rpc('Ws.GetStatus').catch(() => null)) as { connected?: boolean } | null;
    if (ws?.connected) return (Date.now() - start) / 1000;
  }
  return null;
}

if (args.includes('--status')) {
  await status();
} else {
  const name = option('--url-var') ?? fail('Usage: pnpm shelly:link --host <ip> --url-var <VAR>');
  const server = env[name] ?? fail(`Set ${name} in .env.`);
  // A token as newDeviceToken makes it (wm1_ and 43 base64url characters), not a placeholder.
  if (!/^wss:\/\/[^/]+\/v1\/plugs\/link\?token=wm1_[A-Za-z0-9_-]{40,}$/.test(server)) {
    fail(`${name} is not a fast-channel address (wss://…/v1/plugs/link?token=…).`);
  }
  const before = await relay();
  console.log('Relay on before:', before);
  const answer = (await rpc('Ws.SetConfig', {
    config: { enable: true, server, ssl_ca: 'ca.pem' },
  })) as { restart_required?: boolean };
  console.log('Ws.SetConfig: restart required =', answer.restart_required === true);
  if (answer.restart_required) {
    await rpc('Shelly.Reboot');
    console.log('Restarting…');
    await sleep(5000);
  }
  const after = await waitConnected(60);
  if (after === null) fail('Not connected after 60 s: check the address and the plug.');
  console.log(`Connected (${after} s).`);
  await status();
  if ((await relay()) !== before) console.log('NOTE: the relay changed with the restart.');
}
