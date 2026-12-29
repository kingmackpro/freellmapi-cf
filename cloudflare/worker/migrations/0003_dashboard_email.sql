-- Store the administrator email required by the original dashboard auth contract.
-- Nullable keeps existing /admin MVP installations upgradeable; new /api/auth
-- setup requests always populate it.
ALTER TABLE dashboard_admins ADD COLUMN email TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_dashboard_admins_email
  ON dashboard_admins(email)
  WHERE email IS NOT NULL;
