-- 7Star Enterprise Hospitality OS — Migration 0002
-- Production Seed: The Tribe Lounge (Thika) + PBKDF2-SHA256 Staff RBAC + Zones + Menu + Sample VIP Guest
-- NOTE: Zero plaintext passwords are stored in this migration.

INSERT OR IGNORE INTO tenants (id, slug, business_name, location, motto, brand_accent, latitude, longitude, geofence_radius_m, timezone, currency, wallet_class_id, door_qr_secret, kitchen_open, status) VALUES (
  'tenant_the_tribe', 'the_tribe_lounge', 'The Tribe Lounge', 'Thika Town, Kenya', 'RELAX. EAT. DRINK. REPEAT', '#DC2626',
  -1.0381276, 37.0728547, 120, 'Africa/Nairobi', 'KES',
  '3388000000023254333.the_tribe_lounge_vip_v1',
  'efe7bb18bea9d240e1df43ffac3f6df652791cd7de9ac01bb225ff1e330ae3b6',
  1, 'active'
);

INSERT OR IGNORE INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active) VALUES ('stf_7star_founder', 'tenant_the_tribe', '7star_founder', '7Star Platform Founder', 'super_admin', NULL, 'pbkdf2_sha256$100000$1ab4fc33758f560e66230c8cd813ca84$56557b420dfba57d83f7b4d9b6ddc5b8dcca613ea1a5f3fba9fad9f4d6b57fda', 1);
INSERT OR IGNORE INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active) VALUES ('stf_tribe_owner', 'tenant_the_tribe', 'owner', 'Tribe Lounge Owner', 'venue_owner', NULL, 'pbkdf2_sha256$100000$ffda8ad14f5b36e0f7be7343c87cf4be$4432e76ef0aa24e43b55a5a12fcb8d656697d4bde2c5b1be1f8351f254a5c73b', 1);
INSERT OR IGNORE INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active) VALUES ('stf_tribe_manager', 'tenant_the_tribe', 'manager', 'Floor Manager', 'manager', NULL, 'pbkdf2_sha256$100000$d2104f3c0646ea4b65c6ef18145d971d$55abb989cba1c30c5fc36b103f984a09e5d7a3ba8e7ff8688ac6a7c3a06f5cf8', 1);
INSERT OR IGNORE INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active) VALUES ('stf_tribe_cashier', 'tenant_the_tribe', 'cashier', 'Main Till Cashier', 'cashier', NULL, 'pbkdf2_sha256$100000$dde863319ae9b0af62d723bd91b97954$ec7b69aff97382b3a467deaad5034e56058854b739b1cdd2c8f143e8117c362c', 1);
INSERT OR IGNORE INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active) VALUES ('stf_tribe_kitchen', 'tenant_the_tribe', 'kitchen', 'Head Chef KDS', 'kitchen', 'kitchen', 'pbkdf2_sha256$100000$0baa9f709d329d51804dbf9a3272fd56$edbb6d946191e7ac860172decfec9fb9e330ea219f981b573335f097975e8d5b', 1);
INSERT OR IGNORE INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active) VALUES ('stf_tribe_bar', 'tenant_the_tribe', 'bar', 'Lead Mixologist KDS', 'bar', 'bar', 'pbkdf2_sha256$100000$b57580b099ee7f4c766f1b7df04d22b8$943c9cca52767d06bedae8544ec538dadf97e367b7c869f5c877b91a834b82af', 1);
INSERT OR IGNORE INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active) VALUES ('stf_tribe_dj', 'tenant_the_tribe', 'dj', 'Resident DJ Booth', 'dj', 'dj', 'pbkdf2_sha256$100000$681af341aedd43adfbead346f9123098$e0df7821973188fc3865c0527eec15a490578decabab5ec9e76aba309521a09a', 1);
INSERT OR IGNORE INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active) VALUES ('stf_tribe_gate', 'tenant_the_tribe', 'gate', 'VIP Door Security', 'bouncer', NULL, 'pbkdf2_sha256$100000$53768f52fc800b140d1910eea4e82393$fda0896ade95488ae35eb2e7be6e4103e0671b2ecaf812c4da51ecc39dcba7ec', 1);

INSERT OR IGNORE INTO venue_zones (id, tenant_id, name, capacity, tables_csv, sort_order) VALUES ('zn_tribe_vip', 'tenant_the_tribe', 'VIP Lounge', 8, 'VIP-1,VIP-2,VIP-3,VIP-4', 1);
INSERT OR IGNORE INTO venue_zones (id, tenant_id, name, capacity, tables_csv, sort_order) VALUES ('zn_tribe_terrace', 'tenant_the_tribe', 'Main Terrace', 6, 'T1,T2,T3,T4,T5,T6', 2);
INSERT OR IGNORE INTO venue_zones (id, tenant_id, name, capacity, tables_csv, sort_order) VALUES ('zn_tribe_bar', 'tenant_the_tribe', 'Signature Bar Counter', 2, 'B1,B2,B3,B4', 3);
INSERT OR IGNORE INTO venue_zones (id, tenant_id, name, capacity, tables_csv, sort_order) VALUES ('zn_tribe_dj', 'tenant_the_tribe', 'DJ Cabana', 10, 'CAB-1,CAB-2', 4);

INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_platter', 'tenant_the_tribe', 'K-PLT-01', 'Grill & Platters', 'Tribe Signature Nyama Platter (4 Pax)', 4500, 'kitchen', 1, 'stf_tribe_owner');
INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_wings', 'tenant_the_tribe', 'K-WNG-02', 'Starters', 'Smoky Sticky Chicken Wings', 1200, 'kitchen', 1, 'stf_tribe_owner');
INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_tilapia', 'tenant_the_tribe', 'K-TLP-03', 'Mains', 'Whole Fried Thika Tilapia & Ugali', 1850, 'kitchen', 1, 'stf_tribe_owner');
INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_fries', 'tenant_the_tribe', 'K-FRS-04', 'Sides', 'Masala Loaded Fries', 650, 'kitchen', 1, 'stf_tribe_owner');
INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_hennessy', 'tenant_the_tribe', 'B-HEN-01', 'VIP Bottles', 'Hennessy VS 750ml + 4 Mixers', 11500, 'bar', 1, 'stf_tribe_owner');
INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_belvedere', 'tenant_the_tribe', 'B-BLV-02', 'VIP Bottles', 'Belvedere Vodka 750ml', 9800, 'bar', 1, 'stf_tribe_owner');
INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_cocktail', 'tenant_the_tribe', 'B-CKT-03', 'Cocktails', 'Tribe Sunset Dawa', 950, 'bar', 1, 'stf_tribe_owner');
INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_tusker', 'tenant_the_tribe', 'B-TSK-04', 'Beers', 'Tusker Malt Bucket (6 Bottles)', 2400, 'bar', 1, 'stf_tribe_owner');
INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_shisha', 'tenant_the_tribe', 'B-SHS-05', 'Lounge Specials', 'Double Apple Mint Shisha', 2000, 'bar', 1, 'stf_tribe_owner');
INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES ('mnu_tribe_shoutout', 'tenant_the_tribe', 'D-SHT-01', 'DJ Experiences', 'VIP Birthday / Table Song Request & Shoutout', 1000, 'dj', 1, 'stf_tribe_owner');

INSERT OR IGNORE INTO guests (id, tenant_id, phone_e164, full_name, card_code, birth_date, vip_tier, loyalty_points, loyalty_stamps, visits_count, total_spend_kes, active_table_label) VALUES ('gst_tribe_vip_sample', 'tenant_the_tribe', '254700000097', 'Amani VIP Member', 'TRIBE-FB1A78', '1996-12-10', 'gold', 320, 4, 7, 42500, 'VIP-1');
