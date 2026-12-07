// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The copy of shelly/wattometro.js (or wattometro-plug.js) uploaded to a
 * Shelly, with the URL and token written into INSTALLED: the EM Gen3 empties
 * its KVS on every reboot (docs/shelly.md, "KVS"), the script's code survives.
 * The plug's script also takes whether to send the per-second values
 * (INSTALLED_SECONDS). Only the uploaded copy has them; the repository's files
 * keep them empty.
 */
const MARKER = "let INSTALLED = { url: '', token: '' };";
const SECONDS_MARKER = 'let INSTALLED_SECONDS = null;';

export function embedConfig(
  code: string,
  config: { url: string; token: string; seconds?: boolean },
): string {
  if (!code.includes(MARKER)) throw new Error(`the script lacks: ${MARKER}`);
  let embedded = code.replace(
    MARKER,
    `let INSTALLED = { url: ${JSON.stringify(config.url)}, token: ${JSON.stringify(config.token)} };`,
  );
  if (config.seconds !== undefined) {
    if (!code.includes(SECONDS_MARKER)) throw new Error(`the script lacks: ${SECONDS_MARKER}`);
    embedded = embedded.replace(SECONDS_MARKER, `let INSTALLED_SECONDS = ${config.seconds};`);
  }
  return embedded;
}
