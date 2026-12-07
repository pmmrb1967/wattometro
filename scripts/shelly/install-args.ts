// SPDX-License-Identifier: AGPL-3.0-or-later
/** What pnpm shelly:install is told, and which script a Shelly takes (scripts/shelly-install.ts). */

export type ScriptKind = 'meter' | 'plug';

export const SCRIPTS: Record<ScriptKind, string> = {
  meter: 'wattometro.js',
  plug: 'wattometro-plug.js',
};

/**
 * The KVS keys' prefix: the Plug M Gen3 on firmware 2.2.0 refuses keys with
 * dots (docs/shelly.md, "Tomadas"); the EM Gen3 on 2.1.0 takes them.
 */
export const KVS_PREFIX: Record<ScriptKind, string> = {
  meter: 'wattometro.',
  plug: 'wattometro_',
};

export interface InstallArgs {
  /** The Shelly's address; SHELLY_HOST otherwise. */
  host?: string;
  /** The .env variable holding the device token; SHELLY_DEVICE_TOKEN otherwise. */
  tokenVar?: string;
  /** Whether a plug sends its per-second values. */
  seconds: boolean;
}

export function parseArgs(argv: readonly string[]): InstallArgs {
  const args: InstallArgs = { seconds: true };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === '--') continue;
    else if (arg === '--host') args.host = value();
    else if (arg === '--token-var') args.tokenVar = value();
    else if (arg === '--no-seconds') args.seconds = false;
    else throw new Error(`Unknown option ${arg} (--host, --token-var, --no-seconds)`);
  }
  return args;
}

/**
 * The script for a device, from Shelly.GetStatus: an energy meter has em1:0
 * (the Shelly EM Gen3), a metered plug switch:0 with apower (the Shelly Plug M Gen3).
 */
export function scriptKind(status: Record<string, unknown>): ScriptKind | null {
  if ('em1:0' in status) return 'meter';
  const plug = status['switch:0'];
  if (typeof plug === 'object' && plug !== null && 'apower' in plug) return 'plug';
  return null;
}
