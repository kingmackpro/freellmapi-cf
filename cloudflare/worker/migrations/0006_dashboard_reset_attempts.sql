-- Bound online guesses against the operator's short-lived reset code.
ALTER TABLE dashboard_password_resets
  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
