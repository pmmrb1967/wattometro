-- SPDX-License-Identifier: AGPL-3.0-or-later
-- What a named use of a plug looked like (docs/shelly.md, "O que está ligado";
-- useSignature, src/nilm/plug-check.ts), to know that appliance again on the
-- plug next time (src/nilm/plug-recognise.ts) after its seconds are gone
-- (30 days). Only on kind 'use'; null on the older ones.
ALTER TABLE plug_labels ADD COLUMN power_w INTEGER;
ALTER TABLE plug_labels ADD COLUMN peak_w INTEGER;
ALTER TABLE plug_labels ADD COLUMN period_s INTEGER;
