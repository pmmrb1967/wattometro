-- SPDX-License-Identifier: AGPL-3.0-or-later
-- What was on a plug, and when (docs/shelly.md, "O que está ligado"): the
-- user says it, and the plug's uses then are that appliance's
-- (src/domain/plug-labels.ts). Free names: an appliance the app has not
-- learned yet can be named here first.
-- - kind 'plugged': on the plug from `start` until `end` (null: still on);
-- - kind 'use': one use the user named afterwards ("o que era?"), [start, end).
CREATE TABLE plug_labels (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households (id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices (id),
  kind TEXT NOT NULL CHECK (kind IN ('plugged', 'use')),
  start INTEGER NOT NULL,
  "end" INTEGER,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK ("end" IS NULL OR "end" > start),
  CHECK (kind = 'plugged' OR "end" IS NOT NULL)
);

CREATE INDEX plug_labels_device ON plug_labels (household_id, device_id, start);
