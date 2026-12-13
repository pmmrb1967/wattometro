-- SPDX-License-Identifier: AGPL-3.0-or-later
-- The fast channel to a plug (docs/shelly.md, "Ligar e desligar"): the plug opens a WebSocket
-- to the server with this token in the URL (its firmware sends no headers), so it is its own,
-- not the ingest token: a leaked one reveals no measurement. Only its SHA-256, as the other.
ALTER TABLE devices ADD COLUMN link_token_hash TEXT;
CREATE UNIQUE INDEX devices_link_token_hash ON devices (link_token_hash)
  WHERE link_token_hash IS NOT NULL;
