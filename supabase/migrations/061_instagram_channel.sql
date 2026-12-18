-- ============================================================
-- 061_instagram_channel
--
-- Canal Instagram (fase 1: DMs), PR 1 de 5.
-- Spec: docs/superpowers/specs/2026-12-18-canal-instagram-dms-design.md
--
-- * contacts / conversations ganan `channel` ('whatsapp' | 'instagram').
--   Todo lo existente queda 'whatsapp' por el default.
-- * Un contacto de Instagram guarda phone = '' (mismo precedente que los
--   contactos solo-BSUID de la 040) y se identifica por
--   (account_id, ig_business_account_id, ig_user_id): el IGSID solo vale
--   para una página/cuenta de Instagram (spec 7b).
-- * instagram_config: una fila por cuenta de wacrm, tokens cifrados con
--   ENCRYPTION_KEY. Desconectar pone activo = false y conserva la fila.
--
-- Idempotente y aditiva: no modifica filas existentes ni cambia
-- restricciones previas.
-- ============================================================

-- ---- contacts ----------------------------------------------------
ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'whatsapp',
  ADD COLUMN IF NOT EXISTS ig_user_id TEXT,
  ADD COLUMN IF NOT EXISTS ig_username TEXT,
  ADD COLUMN IF NOT EXISTS ig_business_account_id TEXT;

ALTER TABLE contacts DROP CONSTRAINT IF EXISTS contacts_channel_valido;
ALTER TABLE contacts
  ADD CONSTRAINT contacts_channel_valido
  CHECK (channel IN ('whatsapp', 'instagram'));

ALTER TABLE contacts DROP CONSTRAINT IF EXISTS contacts_instagram_identidad;
ALTER TABLE contacts
  ADD CONSTRAINT contacts_instagram_identidad
  CHECK (channel <> 'instagram' OR (ig_user_id IS NOT NULL AND ig_business_account_id IS NOT NULL));

COMMENT ON COLUMN contacts.channel IS
  'Canal del contacto: whatsapp o instagram. La misma persona en dos canales son dos contactos.';
COMMENT ON COLUMN contacts.ig_user_id IS
  'IGSID: identificador del usuario con alcance de la página/cuenta de Instagram. Llave de entrada.';
COMMENT ON COLUMN contacts.ig_username IS
  'Usuario de Instagram, sin @. Solo para mostrar; nunca como llave.';
COMMENT ON COLUMN contacts.ig_business_account_id IS
  'Cuenta de Instagram Business por la que llegó el contacto (el IGSID solo vale para ella).';

CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_account_ig_user
  ON contacts (account_id, ig_business_account_id, ig_user_id)
  WHERE ig_user_id IS NOT NULL;

-- ---- conversations -----------------------------------------------
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'whatsapp',
  ADD COLUMN IF NOT EXISTS ig_business_account_id TEXT;

ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_channel_valido;
ALTER TABLE conversations
  ADD CONSTRAINT conversations_channel_valido
  CHECK (channel IN ('whatsapp', 'instagram'));

COMMENT ON COLUMN conversations.channel IS
  'Canal de la conversación; se copia del contacto al crearla y nunca mezcla canales.';

CREATE INDEX IF NOT EXISTS idx_conversations_account_channel
  ON conversations (account_id, channel);

-- ---- instagram_config --------------------------------------------
CREATE TABLE IF NOT EXISTS instagram_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL,
  ig_business_account_id TEXT NOT NULL,
  ig_username TEXT,
  access_token TEXT NOT NULL,
  page_access_token TEXT NOT NULL,
  verify_token TEXT,
  activo BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE instagram_config IS
  'Conexión de Instagram Business por cuenta (página de Facebook + token de usuario del sistema). Tokens cifrados.';

-- Una cuenta de Instagram solo puede estar ACTIVA en una cuenta de wacrm.
-- Desconectada (activo = false) queda libre para conectarse en otra.
CREATE UNIQUE INDEX IF NOT EXISTS idx_instagram_config_ig_activa
  ON instagram_config (ig_business_account_id)
  WHERE activo;

ALTER TABLE instagram_config ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS instagram_config_select ON instagram_config;
DROP POLICY IF EXISTS instagram_config_insert ON instagram_config;
DROP POLICY IF EXISTS instagram_config_update ON instagram_config;
DROP POLICY IF EXISTS instagram_config_delete ON instagram_config;
CREATE POLICY instagram_config_select ON instagram_config FOR SELECT USING (is_account_member(account_id));
CREATE POLICY instagram_config_insert ON instagram_config FOR INSERT WITH CHECK (is_account_member(account_id, 'admin'));
CREATE POLICY instagram_config_update ON instagram_config FOR UPDATE USING (is_account_member(account_id, 'admin'));
CREATE POLICY instagram_config_delete ON instagram_config FOR DELETE USING (is_account_member(account_id, 'admin'));

DROP TRIGGER IF EXISTS set_updated_at ON instagram_config;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON instagram_config
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ---- redeem_invitation ---------------------------------------------
-- instagram_config es dato de la cuenta: un invitado cuya cuenta vieja ya
-- conectó Instagram no puede perderla al aceptar la invitación. Copia exacta
-- de la versión de 047 con una línea más (instagram_config).
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM instagram_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;
