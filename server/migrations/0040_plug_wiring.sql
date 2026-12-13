-- SPDX-License-Identifier: AGPL-3.0-or-later
-- The wiring up to each plug (docs/shelly.md, "Ligação até à tomada"): per plug and Lisbon
-- day, the plug's voltage minus the house meter's, minute by minute (decivolts), summed
-- over the minutes the plug drew nothing (idle_*) and over those it drew a steady power of
-- 300 W or more (on_*, with its current in mA). The browser works out the resistance:
-- (idle average - on average) / current. Written once a day by the Cron (rollups.ts).
CREATE TABLE plug_wiring (
  household_id TEXT NOT NULL REFERENCES households (id),
  device_id TEXT NOT NULL REFERENCES devices (id),
  day TEXT NOT NULL,
  idle_minutes INTEGER NOT NULL,
  idle_dv_sum INTEGER NOT NULL,
  on_minutes INTEGER NOT NULL,
  on_dv_sum INTEGER NOT NULL,
  on_ma_sum INTEGER NOT NULL,
  PRIMARY KEY (device_id, day)
) WITHOUT ROWID;
CREATE INDEX plug_wiring_household_day ON plug_wiring (household_id, day);
