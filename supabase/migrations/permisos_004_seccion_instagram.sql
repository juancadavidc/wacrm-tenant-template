-- Canal Instagram (PR 1): sección contratada `instagram` (contrato I1 v2).
-- Spec: docs/superpowers/specs/2026-12-18-canal-instagram-dms-design.md (7d).
-- Apagada por defecto: es un extra que se enciende por empresa. No
-- se prende para ninguna cuenta, así que las empresas existentes y
-- las nuevas la tienen apagada hasta que se prenda desde la vista de empresas (R5).
-- Re-ejecutable.

-- FORMATO FIJO (la prueba del publicador lo extrae con una regex): una fila
-- por línea, `('<id>', <orden>, <bool>)`. No reformatear.
insert into permisos_secciones (id, orden, prendida_por_defecto) values
  ('instagram', 11, false)
on conflict (id) do nothing;
