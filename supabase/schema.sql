-- ============================================================================
-- KEYVAULT — Supabase Schema for Komerza License Key Backup & Multi-Store SaaS
-- Run this SQL in your Supabase Project: SQL Editor -> New Query -> Run
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Connected Komerza Stores (Multi-Tenant: each Discord server can host its own store)
CREATE TABLE IF NOT EXISTS public.vault_stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT UNIQUE NOT NULL,
  store_id TEXT NOT NULL,
  store_name TEXT NOT NULL DEFAULT 'Komerza Store',
  store_url TEXT DEFAULT '',
  owner_discord_id TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vault_stores_store_id ON public.vault_stores (store_id);
CREATE INDEX IF NOT EXISTS idx_vault_stores_owner ON public.vault_stores (owner_discord_id);

-- 2. License Keys Vault (stores both Komerza-synced delivered keys & manual/stock keys)
CREATE TABLE IF NOT EXISTS public.license_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guild_id TEXT NOT NULL DEFAULT 'default',
  store_id TEXT NOT NULL,
  product_id TEXT DEFAULT '',
  product_name TEXT NOT NULL DEFAULT 'Unknown Product',
  variant_name TEXT DEFAULT '',
  key_value TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'delivered', 'revoked', 'archived')),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'bulk_import', 'komerza_sync', 'webhook')),
  order_id TEXT DEFAULT '',
  customer_email TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (store_id, key_hash)
);

CREATE INDEX IF NOT EXISTS idx_license_keys_store ON public.license_keys (store_id, status);
CREATE INDEX IF NOT EXISTS idx_license_keys_guild ON public.license_keys (guild_id);
CREATE INDEX IF NOT EXISTS idx_license_keys_order ON public.license_keys (order_id);
CREATE INDEX IF NOT EXISTS idx_license_keys_product ON public.license_keys (product_name);

-- 3. Orders Backup Table (disaster recovery snapshot of Komerza orders)
CREATE TABLE IF NOT EXISTS public.orders_backup (
  order_id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL DEFAULT 'default',
  store_id TEXT NOT NULL,
  status TEXT DEFAULT 'Unknown',
  amount NUMERIC(12, 2) DEFAULT 0,
  currency TEXT DEFAULT 'USD',
  customer_email TEXT DEFAULT '',
  discord_user_id TEXT DEFAULT '',
  items_json JSONB DEFAULT '[]'::jsonb,
  raw_json JSONB DEFAULT '{}'::jsonb,
  order_date TIMESTAMPTZ,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_backup_store ON public.orders_backup (store_id, synced_at DESC);

-- Enable Row Level Security (RLS) so keys are NEVER exposed to public anon requests.
-- Your Discord bot accesses these tables securely using SUPABASE_SERVICE_ROLE_KEY.
ALTER TABLE public.vault_stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.license_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders_backup ENABLE ROW LEVEL SECURITY;

-- Auto-update updated_at trigger
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_vault_stores_updated_at ON public.vault_stores;
CREATE TRIGGER trg_vault_stores_updated_at
  BEFORE UPDATE ON public.vault_stores
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_license_keys_updated_at ON public.license_keys;
CREATE TRIGGER trg_license_keys_updated_at
  BEFORE UPDATE ON public.license_keys
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
