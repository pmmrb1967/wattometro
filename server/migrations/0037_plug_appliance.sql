-- SPDX-License-Identifier: AGPL-3.0-or-later
-- What is plugged into a plug (docs/shelly.md, "Aparelho da tomada"), optional:
-- - appliance_labels: the names of the appliances on it, a JSON array (a heater's
--   two levels: ["Aquecedor 1R", "Aquecedor 2R"]); null for a plug used by
--   several (the kitchen's), which is never warned about;
-- - other_since, other_w: a use of another power found by the Cron
--   (server/src/plug-appliance.ts), until it is dismissed, the association is
--   changed, or the appliance is back; other_dismissed_at: the last dismissal,
--   so the same use is not told again.
ALTER TABLE devices ADD COLUMN appliance_labels TEXT;
ALTER TABLE devices ADD COLUMN other_since INTEGER;
ALTER TABLE devices ADD COLUMN other_w INTEGER;
ALTER TABLE devices ADD COLUMN other_dismissed_at INTEGER;

-- The push alert of it, chosen by each device (docs/alerts.md).
ALTER TABLE push_subscriptions ADD COLUMN alert_plug_appliance INTEGER NOT NULL DEFAULT 0
  CHECK (alert_plug_appliance IN (0, 1));
