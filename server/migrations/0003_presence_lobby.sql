-- The Steam lobby a player is in (from the 5Launcher Companion mod), so friends can join it.
ALTER TABLE presence ADD COLUMN lobby_json TEXT;
