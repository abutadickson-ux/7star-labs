/**
 * Generates migrations/0002_seed_tribe_lounge.sql using real WebCrypto PBKDF2-SHA256 (100,000 iterations).
 * Plaintext bootstrap passwords are written ONLY to an external scratch file (never inside the repo or SQL).
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { webcrypto } from 'node:crypto';

const crypto = webcrypto;
const enc = new TextEncoder();

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function randomToken(len = 12) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%';
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  let s = '';
  for (const b of buf) s += alphabet[b % alphabet.length];
  return s;
}

async function hashPassword(plain, iterations = 100_000) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(plain), 'PBKDF2', false, ['deriveBits']);
  const derived = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256$${iterations}$${bytesToHex(salt)}$${bytesToHex(new Uint8Array(derived))}`;
}

function sqlStr(v) {
  if (v === null || v === undefined) return 'NULL';
  return `'${String(v).replace(/'/g, "''")}'`;
}

const staffDefs = [
  { id: 'stf_7star_founder', username: '7star_founder', fullName: '7Star Platform Founder', role: 'super_admin', station: null, password: `7Star!${randomToken(10)}` },
  { id: 'stf_tribe_owner', username: 'owner', fullName: 'Tribe Lounge Owner', role: 'venue_owner', station: null, password: `Tribe!${randomToken(10)}` },
  { id: 'stf_tribe_manager', username: 'manager', fullName: 'Floor Manager', role: 'manager', station: null, password: `Mgr!${randomToken(10)}` },
  { id: 'stf_tribe_cashier', username: 'cashier', fullName: 'Main Till Cashier', role: 'cashier', station: null, password: `Till!${randomToken(10)}` },
  { id: 'stf_tribe_kitchen', username: 'kitchen', fullName: 'Head Chef KDS', role: 'kitchen', station: 'kitchen', password: `Kitch!${randomToken(10)}` },
  { id: 'stf_tribe_bar', username: 'bar', fullName: 'Lead Mixologist KDS', role: 'bar', station: 'bar', password: `Bar!${randomToken(10)}` },
  { id: 'stf_tribe_dj', username: 'dj', fullName: 'Resident DJ Booth', role: 'dj', station: 'dj', password: `Dj!${randomToken(10)}` },
  { id: 'stf_tribe_gate', username: 'gate', fullName: 'VIP Door Security', role: 'bouncer', station: null, password: `Gate!${randomToken(10)}` },
];

const zones = [
  { id: 'zn_tribe_vip', name: 'VIP Lounge', capacity: 8, tables: 'VIP-1,VIP-2,VIP-3,VIP-4', sort: 1 },
  { id: 'zn_tribe_terrace', name: 'Main Terrace', capacity: 6, tables: 'T1,T2,T3,T4,T5,T6', sort: 2 },
  { id: 'zn_tribe_bar', name: 'Signature Bar Counter', capacity: 2, tables: 'B1,B2,B3,B4', sort: 3 },
  { id: 'zn_tribe_dj', name: 'DJ Cabana', capacity: 10, tables: 'CAB-1,CAB-2', sort: 4 },
];

const menuItems = [
  { id: 'mnu_tribe_platter', sku: 'K-PLT-01', category: 'Grill & Platters', name: 'Tribe Signature Nyama Platter (4 Pax)', priceKes: 4500, station: 'kitchen' },
  { id: 'mnu_tribe_wings', sku: 'K-WNG-02', category: 'Starters', name: 'Smoky Sticky Chicken Wings', priceKes: 1200, station: 'kitchen' },
  { id: 'mnu_tribe_tilapia', sku: 'K-TLP-03', category: 'Mains', name: 'Whole Fried Thika Tilapia & Ugali', priceKes: 1850, station: 'kitchen' },
  { id: 'mnu_tribe_fries', sku: 'K-FRS-04', category: 'Sides', name: 'Masala Loaded Fries', priceKes: 650, station: 'kitchen' },
  { id: 'mnu_tribe_hennessy', sku: 'B-HEN-01', category: 'VIP Bottles', name: 'Hennessy VS 750ml + 4 Mixers', priceKes: 11500, station: 'bar' },
  { id: 'mnu_tribe_belvedere', sku: 'B-BLV-02', category: 'VIP Bottles', name: 'Belvedere Vodka 750ml', priceKes: 9800, station: 'bar' },
  { id: 'mnu_tribe_cocktail', sku: 'B-CKT-03', category: 'Cocktails', name: 'Tribe Sunset Dawa', priceKes: 950, station: 'bar' },
  { id: 'mnu_tribe_tusker', sku: 'B-TSK-04', category: 'Beers', name: 'Tusker Malt Bucket (6 Bottles)', priceKes: 2400, station: 'bar' },
  { id: 'mnu_tribe_shisha', sku: 'B-SHS-05', category: 'Lounge Specials', name: 'Double Apple Mint Shisha', priceKes: 2000, station: 'bar' },
  { id: 'mnu_tribe_shoutout', sku: 'D-SHT-01', category: 'DJ Experiences', name: 'VIP Birthday / Table Song Request & Shoutout', priceKes: 1000, station: 'dj' },
];

const lines = [
  '-- 7Star Enterprise Hospitality OS — Migration 0002',
  '-- Production Seed: The Tribe Lounge (Thika) + PBKDF2-SHA256 Staff RBAC + Zones + Menu + Sample VIP Guest',
  '-- NOTE: Zero plaintext passwords are stored in this migration.',
  '',
  `INSERT OR IGNORE INTO tenants (id, slug, business_name, location, motto, brand_accent, latitude, longitude, geofence_radius_m, timezone, currency, wallet_class_id, door_qr_secret, kitchen_open, status) VALUES (`,
  `  'tenant_the_tribe', 'the_tribe_lounge', 'The Tribe Lounge', 'Thika Town, Kenya', 'RELAX. EAT. DRINK. REPEAT', '#DC2626',`,
  `  -1.0381276, 37.0728547, 120, 'Africa/Nairobi', 'KES',`,
  `  '3388000000023254333.the_tribe_lounge_vip_v1',`,
  `  'efe7bb18bea9d240e1df43ffac3f6df652791cd7de9ac01bb225ff1e330ae3b6',`,
  `  1, 'active'`,
  `);`,
  '',
];

const credRecords = [];
for (const s of staffDefs) {
  const hash = await hashPassword(s.password);
  lines.push(
    `INSERT OR IGNORE INTO staff_users (id, tenant_id, username, full_name, role, station_scope, password_hash, active) VALUES (` +
      `${sqlStr(s.id)}, 'tenant_the_tribe', ${sqlStr(s.username)}, ${sqlStr(s.fullName)}, ${sqlStr(s.role)}, ${sqlStr(s.station)}, ${sqlStr(hash)}, 1);`
  );
  credRecords.push({
    tenantSlug: 'the_tribe_lounge',
    username: s.username,
    role: s.role,
    stationScope: s.station,
    password: s.password,
  });
}

lines.push('');
for (const z of zones) {
  lines.push(
    `INSERT OR IGNORE INTO venue_zones (id, tenant_id, name, capacity, tables_csv, sort_order) VALUES (` +
      `${sqlStr(z.id)}, 'tenant_the_tribe', ${sqlStr(z.name)}, ${z.capacity}, ${sqlStr(z.tables)}, ${z.sort});`
  );
}

lines.push('');
for (const m of menuItems) {
  lines.push(
    `INSERT OR IGNORE INTO menu_items (id, tenant_id, sku, category, name, price_kes, station, available, updated_by) VALUES (` +
      `${sqlStr(m.id)}, 'tenant_the_tribe', ${sqlStr(m.sku)}, ${sqlStr(m.category)}, ${sqlStr(m.name)}, ${m.priceKes}, ${sqlStr(m.station)}, 1, 'stf_tribe_owner');`
  );
}

lines.push('');
// Synthetic sample VIP member (never uses real personal numbers)
lines.push(
  `INSERT OR IGNORE INTO guests (id, tenant_id, phone_e164, full_name, card_code, birth_date, vip_tier, loyalty_points, loyalty_stamps, visits_count, total_spend_kes, active_table_label) VALUES (` +
    `'gst_tribe_vip_sample', 'tenant_the_tribe', '254700000097', 'Amani VIP Member', 'TRIBE-FB1A78', '1996-12-10', 'gold', 320, 4, 7, 42500, 'VIP-1');`
);

const outSqlPath = resolve('migrations/0002_seed_tribe_lounge.sql');
writeFileSync(outSqlPath, lines.join('\n') + '\n', 'utf8');

const credPath = 'C:/Users/RACHEL/.gemini/antigravity/brain/0cc91395-6489-4444-9643-d44b39967538/scratch/bootstrap_staff_credentials.json';
mkdirSync(dirname(credPath), { recursive: true });
writeFileSync(credPath, JSON.stringify({ generatedAt: new Date().toISOString(), staff: credRecords }, null, 2), 'utf8');

console.log(`Generated ${outSqlPath} (${staffDefs.length} staff, ${zones.length} zones, ${menuItems.length} menu items)`);
console.log(`Bootstrap credentials saved outside repo at: ${credPath}`);
