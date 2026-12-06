import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { FeedList, FilterBar } from '../components/FeedView.tsx'
import { Compose } from '../components/Compose.tsx'
import { OrdersView } from '../components/OrdersView.tsx'
import { api, type PickupPoint } from '../lib/api.ts'
import { useSession } from '../lib/auth-client.ts'
import { useAreaList, useFeed } from '../lib/use-feed.ts'
import { useRealtime } from '../lib/use-realtime.ts'

/** R3: community-tag units are NCNU colleges — the labs list filtered to the
 *  college-* rows (legacy lab rows stay in DB for backwards compat). */
function useColleges() {
  const [colleges, setColleges] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    api<{ labs: { id: string; name: string }[] }>('/api/labs')
      .then((r) => setColleges(r.labs.filter((l) => l.id.startsWith('college-'))))
      .catch(() => setColleges([]))
  }, [])
  return colleges
}

type MySchool = { id: string; name: string; source: string; verifiedAt: number }

/** R3: the signed-in user's school memberships (empty for visitors). */
function useMySchools(): MySchool[] {
  const { data: session } = useSession()
  const [schools, setSchools] = useState<MySchool[]>([])
  useEffect(() => {
    if (!session?.user) {
      setSchools([])
      return
    }
    api<{ schools?: MySchool[] }>('/api/me')
      .then((r) => setSchools(r.schools ?? []))
      .catch(() => setSchools([]))
  }, [session?.user])
  return schools
}

function useUiLang(): string {
  const { i18n } = useTranslation()
  const { data: session } = useSession()
  return (session?.user?.lang as string | undefined) ?? i18n.language
}

/** 探索 (R1 home): anonymous-capable feed with area filter + R3 school tabs. */
export function HomePage() {
  const { t } = useTranslation('feed')
  const { data: session } = useSession()
  const uiLang = useUiLang()
  const areas = useAreaList()
  const labs = useColleges()
  const mySchools = useMySchools()
  const [area, setArea] = useState<string | null>(null)
  const [lab, setLab] = useState<string | null>(null)
  // R3: members get [全校｜開放市場] tabs (default 全校); visitors and
  // anonymous users see the open marketplace feed only.
  const [tab, setTab] = useState<'school' | 'open'>('school')
  const primarySchool = mySchools[0] ?? null
  const isMember = primarySchool != null
  const effectiveTab = isMember ? tab : 'open'
  const schoolFilter = effectiveTab === 'school' ? primarySchool.id : 'open'
  const feed = useFeed(45_000, { area, lab, school: schoolFilter }, uiLang)
  // R3 Phase 3: realtime signals refresh the feed immediately (polling at
  // 45s remains as the heartbeat fallback).
  useRealtime(() => {
    void feed.refresh()
  })

  return (
    <div className="space-y-4">
      {isMember && (
        <div className="flex gap-2" role="tablist">
          <button
            role="tab"
            aria-selected={effectiveTab === 'school'}
            onClick={() => setTab('school')}
            className={
              effectiveTab === 'school'
                ? 'cursor-pointer rounded-md bg-stone-800 px-3 py-1.5 text-sm font-semibold text-white'
                : 'cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-100'
            }
          >
            🏫 {primarySchool.name}
          </button>
          <button
            role="tab"
            aria-selected={effectiveTab === 'open'}
            onClick={() => setTab('open')}
            className={
              effectiveTab === 'open'
                ? 'cursor-pointer rounded-md bg-stone-800 px-3 py-1.5 text-sm font-semibold text-white'
                : 'cursor-pointer rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm text-stone-600 hover:bg-stone-100'
            }
          >
            🌐 {t('openMarketTab')}
          </button>
        </div>
      )}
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

/** ＋發布: request / offer wizard (school scope + community + pickup + area + fee). */
export function PublishPage() {
  const { t } = useTranslation('feed')
  const { data: session } = useSession()
  const navigate = useNavigate()
  const labs = useColleges()
  const areas = useAreaList()
  const [points, setPoints] = useState<PickupPoint[]>([])
  const [defaultArea, setDefaultArea] = useState<string | null>(null)
  const [primarySchool, setPrimarySchool] = useState<{ id: string; name: string } | null>(null)

  useEffect(() => {
    if (!session?.user) return
    api<{ pickupPoints: PickupPoint[] }>('/api/pickup-points')
      .then((r) => setPoints(r.pickupPoints.filter((p) => p.owner === 'me' && !p.archived_at)))
      .catch(() => setPoints([]))
    api<{ prefs?: { defaultArea?: string | null }; schools?: { id: string; name: string }[] }>(
      '/api/me',
    )
      .then((r) => {
        setDefaultArea(r.prefs?.defaultArea ?? null)
        const first = r.schools?.[0]
        setPrimarySchool(first ? { id: first.id, name: first.name } : null)
      })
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
        primarySchool={primarySchool}
        onPosted={() => navigate('/')}
      />
      <p className="text-xs text-stone-500">{t('compose.safetyNote')}</p>
    </div>
  )
}

/** 訂單: my orders in both roles (R2 unified orders state machine). */
export function OrdersPage() {
  const { t } = useTranslation('feed')
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">{t('orders.title')}</h1>
      <OrdersView empty={t('empty.orders')} />
    </div>
  )
}
