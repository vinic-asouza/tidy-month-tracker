-- DEV-188: limites mensais opcionais por categoria de gasto (mapa JSONB).
-- Recorrente por usuário; chaves = nomes de categoria; valores = number > 0.
-- RLS existente em finance_settings cobre a coluna.

ALTER TABLE public.finance_settings
  ADD COLUMN IF NOT EXISTS expense_category_limits jsonb NOT NULL DEFAULT '{}'::jsonb;
