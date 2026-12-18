-- ============================================================
-- 062_instagram_config_update_check
--
-- La política UPDATE de instagram_config (061) solo tenía USING: un admin
-- podía, en teoría, mover su fila a otra cuenta cambiando account_id. Se
-- agrega WITH CHECK con la misma condición para que la fila resultante
-- también sea de una cuenta donde el usuario es admin.
-- Idempotente.
-- ============================================================

DROP POLICY IF EXISTS instagram_config_update ON instagram_config;
CREATE POLICY instagram_config_update ON instagram_config FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));
