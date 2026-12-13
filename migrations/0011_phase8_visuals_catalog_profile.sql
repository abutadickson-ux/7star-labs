-- ============================================================================
-- 7Star Enterprise Hospitality OS — Migration 0011 (Phase 8)
--   #1 Studio Catalog Descriptions & Optional HD Product Image URLs
--   #2 Tenant WhatsApp Display Phone, Avatar Sync Timestamp & Meta Catalog ID
-- ============================================================================
PRAGMA foreign_keys = ON;

ALTER TABLE menu_items ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE menu_items ADD COLUMN image_url TEXT NOT NULL DEFAULT '';

ALTER TABLE tenants ADD COLUMN whatsapp_display_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN meta_catalog_id TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants ADD COLUMN avatar_updated_at TEXT;

UPDATE tenants
SET whatsapp_display_phone = CASE
      WHEN whatsapp_display_phone = '' THEN '254732609644'
      ELSE whatsapp_display_phone
    END
WHERE id = 'tenant_the_tribe';
