-- SPDX-License-Identifier: AGPL-3.0-or-later
-- What a Shelly measures (docs/shelly.md, "Papel de cada dispositivo"):
-- - house: the whole house, at the panel (the Shelly EM until now);
-- - circuit: one circuit of the panel;
-- - appliance: a plug (Shelly Plug M Gen3) with one or more appliances.
-- The house's series, contracted power, voltage quality, power alerts and NILM
-- use only 'house' devices; the others are shown on their own.
ALTER TABLE devices ADD COLUMN role TEXT NOT NULL DEFAULT 'house'
  CHECK (role IN ('house', 'circuit', 'appliance'));
