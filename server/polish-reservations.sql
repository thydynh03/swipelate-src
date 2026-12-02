-- Apply once to the primary DB before deploying the quota reservation code.
-- Existing successful usage and token counts are preserved.
ALTER TABLE usage ADD COLUMN reserved_cost REAL NOT NULL DEFAULT 0;
