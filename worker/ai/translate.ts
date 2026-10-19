import { complete, aiModelName } from './complete.ts'

const LANG_NAMES: Record<string, string> = {
  'zh-TW': 'Traditional Chinese (繁體中文, casual tone)',
  en: 'casual English',
}

/**
 * Lazy, cached post-body translation (M6). Translated once per (post, lang)
 * and stored forever in post_translations; reading it again is a DB hit only.
 */
export async function translatePost(
  env: Env,
  postId: string,
  targetLang: 'zh-TW' | 'en',
): Promise<string | null> {
  const cached = await env.DB.prepare(
    'SELECT body_translated FROM post_translations WHERE post_id = ? AND lang = ?',
  )
    .bind(postId, targetLang)
    .first<{ body_translated: string }>()
  if (cached) return cached.body_translated

  const post = await env.DB.prepare('SELECT body, lang FROM posts WHERE id = ?')
    .bind(postId)
    .first<{ body: string; lang: string }>()
  if (!post) return null
  if (post.lang === targetLang) return post.body

  const text = await complete(env, [
    {
      role: 'system',
      content:
        `Translate a short casual lunch-group message. Keep the friendly tone; keep shop/brand names as-is. Output ONLY the translation.`,
    },
    {
      role: 'user',
      content: `Target language: ${LANG_NAMES[targetLang]}\n"""\n${post.body}\n"""`,
    },
  ])

  const cleaned = text.trim().slice(0, 2000)
  if (!cleaned) return null

  await env.DB.prepare(
    'INSERT INTO post_translations (post_id, lang, body_translated, model, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(post_id, lang) DO UPDATE SET body_translated = excluded.body_translated',
  )
    .bind(postId, targetLang, cleaned, aiModelName(env), Date.now())
    .run()

  return cleaned
}
