-- SPDX-License-Identifier: AGPL-3.0-or-later
-- Switching plugs from the app (docs/shelly.md, "Ligar e desligar"):
-- - can_shed: the app may switch it off by itself near the meter's cut, and
--   back on when there is room (only what it switched off);
-- - keep_on: an appliance that must not be interrupted (a freezer); the app
--   asks before switching it off and never sheds it; keep_on_note says which;
-- - relay_on, last_power_w: what the plug's script last reported (relay_on null
--   for scripts that do not say: no switch is offered for them).
ALTER TABLE devices ADD COLUMN can_shed INTEGER NOT NULL DEFAULT 0 CHECK (can_shed IN (0, 1));
ALTER TABLE devices ADD COLUMN keep_on INTEGER NOT NULL DEFAULT 0 CHECK (keep_on IN (0, 1));
ALTER TABLE devices ADD COLUMN keep_on_note TEXT;
ALTER TABLE devices ADD COLUMN relay_on INTEGER CHECK (relay_on IN (0, 1));
ALTER TABLE devices ADD COLUMN last_power_w INTEGER;

-- The latest order for a device's relay, delivered in the answer to its next
-- POST /v1/ingest until the script says it applied it (`k` in the payload).
-- `id` grows with each order, so the script applies each one once and a button
-- pressed on the plug afterwards is not undone.
CREATE TABLE device_commands (
  device_id TEXT PRIMARY KEY REFERENCES devices (id),
  household_id TEXT NOT NULL,
  id INTEGER NOT NULL,
  turn_on INTEGER NOT NULL CHECK (turn_on IN (0, 1)),
  source TEXT NOT NULL CHECK (source IN ('user', 'auto')),
  created_at INTEGER NOT NULL,
  done_at INTEGER,
  -- An automatic cut: the house's peak (VA) that caused it and the plug's power then.
  peak_va INTEGER,
  shed_w INTEGER,
  -- When the push about an automatic order went out (alerts.ts).
  notified_at INTEGER
) WITHOUT ROWID;

CREATE INDEX device_commands_household ON device_commands (household_id);
