-- SPDX-License-Identifier: AGPL-3.0-or-later
-- An appliance left on (docs/alerts.md, "Aparelho esquecido ligado"), optional per plug:
-- - left_on_after_min: tell when the plug has drawn power this long (null: never);
-- - on_since, on_last: its current use as the Cron follows it (server/src/plug-left-on.ts);
-- - left_on_told: the start of the last use told, so each use is told once.
ALTER TABLE devices ADD COLUMN left_on_after_min INTEGER
  CHECK (left_on_after_min IS NULL OR left_on_after_min BETWEEN 10 AND 1440);
ALTER TABLE devices ADD COLUMN on_since INTEGER;
ALTER TABLE devices ADD COLUMN on_last INTEGER;
ALTER TABLE devices ADD COLUMN left_on_told INTEGER;

-- The push alert of it, chosen by each device (docs/alerts.md).
ALTER TABLE push_subscriptions ADD COLUMN alert_plug_left_on INTEGER NOT NULL DEFAULT 0
  CHECK (alert_plug_left_on IN (0, 1));
