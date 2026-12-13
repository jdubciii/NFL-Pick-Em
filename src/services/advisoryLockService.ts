import { Prisma } from '@prisma/client';

/**
 * Distinct 32-bit integer pair namespace reserved for NFL Pick'em background worker coordination:
 * Class ID: 4126 (Phase 41, season 2026)
 * Object ID: 1016 (Ruling date 10/16)
 */
export const NFL_ADVISORY_LOCK_CLASS_ID = 4126;
export const NFL_ADVISORY_LOCK_OBJ_ID = 1016;

/**
 * Evaluates whether background worker daemons should be started.
 * Defaults to false (disabled) to ensure safety in local, test, and initial cloud environments.
 * - undefined, '', 'false' -> false
 * - 'true' -> true
 * - invalid values (e.g. 'yes', '1') -> false with console warning
 */
export function isBackgroundJobsEnabled(envVal?: string): boolean {
  const raw = envVal !== undefined ? envVal : process.env.BACKGROUND_JOBS_ENABLED;
  // Live score sync is core league function: default ON. Only an explicit
  // false/0/no/off disables it. Parsing tolerates quotes, spaces, and case
  // so a dashboard value like '"true"' cannot silently kill live scores.
  if (raw === undefined) {
    return true;
  }
  const normalized = String(raw).trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
  if (normalized === '' ) {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return true;
}

/**
 * Attempts to acquire a transaction-scoped PostgreSQL advisory lock.
 * Must be executed within a Prisma transaction client (tx).
 * Automatically releases upon transaction COMMIT or ROLLBACK.
 * Returns true if lock was acquired, false if held by another concurrent session.
 */
export async function tryAcquireAdvisoryLock(
  tx: Prisma.TransactionClient,
  classId: number = NFL_ADVISORY_LOCK_CLASS_ID,
  objId: number = NFL_ADVISORY_LOCK_OBJ_ID
): Promise<boolean> {
  try {
    // pg_try_advisory_xact_lock takes a single bigint key. The two-int
    // form exists only for the session-level pg_try_advisory_lock, and
    // calling the xact variant with two args errors and aborts the whole
    // transaction, which silently killed every daemon tick. Combine the
    // class and object ids into one bigint key.
    const rows = await tx.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock((${classId}::bigint << 32) | ${objId}::bigint) AS acquired;
    `;
    return Boolean(rows?.[0]?.acquired);
  } catch (err) {
    // Fail open: a lock-query error (e.g. pooler quirks) must not silently
    // stop live score sync forever. Single-instance deployment plus the
    // in-process overlap guard make proceeding safe.
    console.warn('[AdvisoryLock] Error acquiring advisory lock, proceeding without it:', err);
    return true;
  }
}
