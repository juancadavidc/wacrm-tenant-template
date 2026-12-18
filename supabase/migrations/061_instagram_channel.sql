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
  ig_business_account_id TEXT NOT NULL UNIQUE,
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
