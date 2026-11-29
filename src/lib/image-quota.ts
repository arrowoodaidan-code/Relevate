/**
 * Monthly AI-image allowance per account — the database-backed count.
 *
 * Owner decision (2026-11-28, spec /home/team/shared/specs/image-limits-per-tier.md):
 * an account's monthly image allowance equals its monthly listing allowance —
 * Starter 5, Pro 20, Team unlimited, and the 14-day trial counts as Starter
 * (5 for the trial). The refusal mapping lives in entitlement.ts
 * (imageQuotaRefusalFor); this module is only the durable count.
 *
 * WHY A NEW TABLE: generated_content cannot carry the count — it is an upsert
 * keyed on property_id + content_type whose old row is replaced on regeneration,
 * and it only ever stores text from /api/generate, not images. Image generation
 * persists nothing today, so each successful /api/generate-image call inserts
 * exactly one generated_images row, and the quota is the COUNT of those rows
 * this calendar month — the same durable source of truth as the listing quota
 * (countListingsThisMonth). No in-memory counter, nothing client-side: the
 * count survives a server restart and a new session. Calendar-month semantics
 * match the listing quota exactly (both reset on the 1st).
 *
 * generated_images keys on user_id directly — image generation does not require
 * a saved property, and generated_content keys on property_id, not user_id.
 * FK cleanup scripts that delete users must remove these rows BEFORE the users
 * row (see scripts/delete-qa-user.ts, scripts/check-delete-property.ts).
 *
 * Server-only (uses the eager Neon client from "./db").
 */
import { sql } from "./db";

async function ensureSchema(): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS generated_images (
      id           TEXT PRIMARY KEY,
      user_id      TEXT NOT NULL REFERENCES users(id),
      content_type TEXT NOT NULL,
      created_at   TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `;
}

/** Count images this account has actually generated this calendar month. */
export async function countImagesThisMonth(userId: string): Promise<number> {
  await ensureSchema();
  const rows = await sql`
    SELECT COUNT(*)::int AS n FROM generated_images
    WHERE user_id = ${userId} AND created_at >= date_trunc('month', NOW())
  `;
  const n = rows && rows.length > 0 ? Number((rows[0] as Record<string, unknown>).n) : 0;
  return Number.isFinite(n) ? n : 0;
}

/**
 * Record one successful image generation — called only after the image exists,
 * so a failed OpenAI call never consumes allowance. Inserted once per image;
 * there is no upsert, because regenerating a picture is a new per-use cost.
 */
export async function recordImageGeneration(userId: string, contentType: string): Promise<void> {
  await ensureSchema();
  await sql`
    INSERT INTO generated_images (id, user_id, content_type)
    VALUES (${crypto.randomUUID()}, ${userId}, ${contentType})
  `;
}
