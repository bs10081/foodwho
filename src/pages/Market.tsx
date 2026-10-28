import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { FeedList, FilterBar } from '../components/FeedView.tsx'
import { Compose } from '../components/Compose.tsx'
import { api, type PickupPoint } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { useAreaList, useFeed } from '../lib/use-feed.ts'

function useLabs() {
  const [labs, setLabs] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    api<{ labs: { id: string; name: string }[] }>('/api/labs')
      .then((r) => setLabs(r.labs))
      .catch(() => setLabs([]))
  }, [])
  return labs
}

function useUiLang(): string {
  const { i18n } = useTranslation()
  const { data: session } = useSession()
  return (session?.user?.lang as string | undefined) ?? i18n.language
}

/** 探索 (R1 home): anonymous-capable open marketplace with manual area filter. */
export function HomePage() {
  const { t } = useTranslation('feed')
  const { data: session } = useSession()
  const uiLang = useUiLang()
  const areas = useAreaList()
  const labs = useLabs()
  const [area, setArea] = useState<string | null>(null)
  const [lab, setLab] = useState<string | null>(null)
  const feed = useFeed(45_000, { area, lab }, uiLang)

  return (
    <div className="space-y-4">
      <FilterBar
        areas={areas}
        labs={labs}
        area={area}
        lab={lab}
        onArea={setArea}
        onLab={setLab}
      />
      <FeedList
        posts={feed.posts}
        state={feed.state}
        currentUserId={session?.user?.id ?? ''}
        signedIn={Boolean(session?.user)}
        uiLang={uiLang}
        onChanged={() => void feed.refresh()}
        empty={t('empty.open')}
        emptyCta={{ to: '/publish', label: t('emptyCta.publish') }}
      />
    </div>
  )
}

/** 接單: requests someone might still take (open, not yet claimed). */
export function TakePage() {
  const { t } = useTranslation('feed')
  const { data: session } = useSession()
  const uiLang = useUiLang()
  const areas = useAreaList()
  const [area, setArea] = useState<string | null>(null)
  const feed = useFeed(45_000, { area }, uiLang)

  const posts = useMemo(
    () =>
      feed.posts.filter(
        (p) =>
          p.kind === 'request' &&
          p.status === 'open' &&
          p.claim_name == null &&
          p.author_id !== (session?.user?.id ?? ''),
      ),
    [feed.posts, session?.user?.id],
  )

  return (
    <div className="space-y-4">
      <FilterBar
        areas={areas}
        labs={[]}
        area={area}
        lab={null}
        onArea={setArea}
        onLab={() => {}}
      />
      <FeedList
        posts={posts}
        state={feed.state}
        currentUserId={session?.user?.id ?? ''}
        signedIn={Boolean(session?.user)}
        uiLang={uiLang}
        onChanged={() => void feed.refresh()}
        empty={t('empty.take')}
        emptyCta={{ to: '/publish', label: t('emptyCta.offer') }}
      />
    </div>
  )
}

/** ＋發布: request / offer wizard (community optional + pickup + area + fee). */
export function PublishPage() {
  const { t } = useTranslation('feed')
  const { data: session } = useSession()
  const navigate = useNavigate()
  const labs = useLabs()
  const areas = useAreaList()
  const [points, setPoints] = useState<PickupPoint[]>([])
  const [defaultArea, setDefaultArea] = useState<string | null>(null)

  useEffect(() => {
    if (!session?.user) return
    api<{ pickupPoints: PickupPoint[] }>('/api/pickup-points')
      .then((r) => setPoints(r.pickupPoints.filter((p) => p.owner === 'me' && !p.archived_at)))
      .catch(() => setPoints([]))
    api<{ prefs?: { defaultArea?: string | null } }>('/api/me')
      .then((r) => setDefaultArea(r.prefs?.defaultArea ?? null))
      .catch(() => setDefaultArea(null))
  }, [session?.user])

  if (!session?.user) return null

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">{t('compose.title')}</h1>
      <Compose
        labs={labs}
        defaultLabId={session.user.labId ?? null}
        defaultArea={defaultArea}
        pickupPoints={points}
        suggestedAreas={areas.map((a) => a.area)}
        onPosted={() => navigate('/')}
      />
      <p className="text-xs text-stone-500">{t('compose.safetyNote')}</p>
    </div>
  )
}

/** 訂單: posts you authored, joined, helped or claimed. */
export function OrdersPage() {
  const { t } = useTranslation('feed')
  const { data: session } = useSession()
  const uiLang = useUiLang()
  const feed = useFeed(45_000, {}, uiLang)

  const posts = useMemo(() => {
    const uid = session?.user?.id ?? ''
    return feed.posts.filter(
      (p) => p.author_id === uid || p.mine > 0 || p.claim_responder_id === uid,
    )
  }, [feed.posts, session?.user?.id])

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">{t('orders.title')}</h1>
      <FeedList
        posts={posts}
        state={feed.state}
        currentUserId={session?.user?.id ?? ''}
        signedIn={Boolean(session?.user)}
        uiLang={uiLang}
        onChanged={() => void feed.refresh()}
        empty={t('empty.orders')}
        emptyCta={{ to: '/', label: t('emptyCta.explore') }}
      />
    </div>
  )
}
