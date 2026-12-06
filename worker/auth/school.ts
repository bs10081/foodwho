/**
 * R3 school membership: email-domain verification and the membership
 * helpers shared by routes and the better-auth create hook.
 *
 * A user belongs to a school when their email domain matches one of the
 * school's registered domains (case-insensitive, exact suffix on the label
 * boundary — `notncnu.edu.tw` must NOT match `ncnu.edu.tw`). Membership is
 * created lazily: on user create (hook) and on GET /api/me (backstop for
 * accounts that existed before the school era). Admins can also grant
 * membership manually (source='admin') for edge cases.
 */

export type SchoolRow = {
  id: string
  name: string
  domains: string
  is_active: number
}

/** Parse the domain part of an email (after the last @), lowercased. */
export function emailDomain(email: string): string {
  const at = email.lastIndexOf('@')
  if (at < 0) return ''
  return email.slice(at + 1).trim().toLowerCase()
}

/** True when `domain` equals or is a subdomain of `base` (label-aligned). */
function domainMatches(domain: string, base: string): boolean {
  if (!domain || !base) return false
  if (domain === base) return true
  return domain.endsWith('.' + base)
}

/**
 * Resolve the school whose domains match the email, or null. When several
 * schools match (future multi-school), the first active one in id order
 * wins — v1 only seeds NCNU so this is deterministic in practice.
 */
export async function resolveSchoolForEmail(
  db: D1Database,
  email: string,
): Promise<SchoolRow | null> {
  const domain = emailDomain(email)
  if (!domain) return null
  const res = await db
    .prepare('SELECT id, name, domains, is_active FROM schools WHERE is_active = 1 ORDER BY id')
    .all<SchoolRow>()
  for (const row of res.results ?? []) {
    let domains: string[] = []
    try {
      domains = JSON.parse(row.domains) as string[]
    } catch {
      continue // malformed JSON in a school row: skip, never crash sign-in
    }
    if (domains.some((d) => domainMatches(domain, String(d).trim().toLowerCase()))) {
      return row
    }
  }
  return null
}

/**
 * Idempotently ensure the user has membership in the resolved school.
 * Returns the school id when membership exists afterwards (created now or
 * already present), null when the email matches no school.
 */
export async function ensureSchoolMembership(
  db: D1Database,
  userId: string,
  email: string,
  source: 'domain' | 'admin' = 'domain',
): Promise<string | null> {
  const school = await resolveSchoolForEmail(db, email)
  if (!school) return null
  await db
    .prepare(
      `INSERT INTO school_members (user_id, school_id, verified_at, source)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, school_id) DO NOTHING`,
    )
    .bind(userId, school.id, Date.now(), source)
    .run()
  return school.id
}

/** The user's memberships, primary first (earliest verified_at). */
export async function listUserSchools(
  db: D1Database,
  userId: string,
): Promise<{ id: string; name: string; source: string; verifiedAt: number }[]> {
  const res = await db
    .prepare(
      `SELECT s.id, s.name, m.source, m.verified_at
         FROM school_members m JOIN schools s ON s.id = m.school_id
        WHERE m.user_id = ? AND s.is_active = 1
        ORDER BY m.verified_at ASC, s.id ASC`,
    )
    .bind(userId)
    .all<{ id: string; name: string; source: string; verified_at: number }>()
  return (res.results ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    source: r.source,
    verifiedAt: r.verified_at,
  }))
}
