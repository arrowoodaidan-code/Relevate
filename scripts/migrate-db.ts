// Migration script to create production database tables in Neon
import { sql } from "../src/db";

const db = sql();

async function migrate() {
  console.log("Running database migration...");

  await db`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      subscription_tier TEXT NOT NULL DEFAULT 'free',
      password_hash TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `;
  console.log("✓ users table");

  // Entitlement enforcement (2026-11-20): the signup trial tier is 'free'.
  // On an existing database the column default is still 'starter' from the
  // first migration — point it at the trial tier so no future INSERT defaults
  // to a paid plan. Changing a DEFAULT touches NO existing rows; converting
  // existing accounts is scripts/migrate-entitlement-accounts.ts (owner
  // approval required before it is run).
  await db`ALTER TABLE users ALTER COLUMN subscription_tier SET DEFAULT 'free'`;

  await db`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      token TEXT NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `;
  console.log("✓ sessions table");

  await db`
    CREATE TABLE IF NOT EXISTS properties (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      address TEXT NOT NULL,
      details TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `;
  console.log("✓ properties table");

  await db`
    CREATE TABLE IF NOT EXISTS generated_content (
      id TEXT PRIMARY KEY,
      property_id TEXT NOT NULL REFERENCES properties(id),
      content_type TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `;
  console.log("✓ generated_content table");

  // Monthly image-quota ledger (spec image-limits-per-tier.md): one row per
  // successful /api/generate-image call. Keys on user_id directly — image
  // generation does not require a saved property. FK cleanup scripts must
  // delete these rows BEFORE the users row (delete-qa-user, check-delete-property).
  await db`
    CREATE TABLE IF NOT EXISTS generated_images (
      id           TEXT PRIMARY KEY,
      user_id      TEXT NOT NULL REFERENCES users(id),
      content_type TEXT NOT NULL,
      created_at   TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `;
  console.log("✓ generated_images table");

  // Saved design templates (template-replica renderer persistence).
  // image_data_url holds the uploaded raster template (≤4MB base64 data URL);
  // width/height are its natural pixel dimensions (determine flyer vs social);
  // style_description is the vision-analysis brand/style summary (nullable);
  // regions is a JSONB array of TemplateRegion (id, label, kind, fractional
  // x/y/w/h 0–1, optional textColor/fontFamily/fontWeight/fontSizePx/align).
  await db`
    CREATE TABLE IF NOT EXISTS templates (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      image_data_url TEXT NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      style_description TEXT,
      regions JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `;
  console.log("✓ templates table");
  // User-created from-scratch design templates (rev-35 pivot / task 856289a6).
  // `design` holds the full DesignDoc JSONB (native layers — no raster), with
  // width/height mirrored to columns for convenience. Reopening into the
  // editor / rendering read straight from `design`.
  await db`
    CREATE TABLE IF NOT EXISTS design_templates (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      design JSONB NOT NULL,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `;
  console.log("✓ design_templates table");

    // Time-boxed trial windows (task b8d0d115). Both nullable — NULL means
  // "no window", so every pre-existing account behaves exactly as before.
  await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS access_starts_at timestamptz`;
  await db`ALTER TABLE users ADD COLUMN IF NOT EXISTS access_expires_at timestamptz`;
  console.log("✓ users.access_starts_at / access_expires_at (nullable trial window)");
  console.log("Migration complete!");
}

migrate()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
