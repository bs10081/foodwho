import { useEffect } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import {
  APP_STAGE,
  APP_VERSION_LABEL,
  getChangelogReleases,
  markChangelogSeen,
  type ChangelogSectionKind,
} from '../lib/changelog.ts'
import {
  BrandLogo,
  IconArrowLeft,
  IconCheckCircle,
  IconSparkles,
  IconZap,
} from '../components/Icons.tsx'

function sectionMeta(kind: ChangelogSectionKind, t: (k: string) => string) {
  switch (kind) {
    case 'new':
      return {
        label: t('changelog.sectionNew'),
        icon: IconSparkles,
        pillClass:
          'bg-orange-50 text-orange-700 ring-1 ring-orange-200/80 dark:bg-orange-500/15 dark:text-orange-300 dark:ring-orange-500/30',
        dotClass: 'bg-orange-500',
      }
    case 'improved':
      return {
        label: t('changelog.sectionImproved'),
        icon: IconZap,
        pillClass:
          'bg-sky-50 text-sky-700 ring-1 ring-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30',
        dotClass: 'bg-sky-500',
      }
    case 'fix':
      return {
        label: t('changelog.sectionFix'),
        icon: IconCheckCircle,
        pillClass:
          'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30',
        dotClass: 'bg-emerald-500',
      }
  }
}

export function ChangelogPage() {
  const { t, i18n } = useTranslation('common')
  const releases = getChangelogReleases(i18n.language)

  useEffect(() => {
    markChangelogSeen()
  }, [])

  return (
    <div className="mx-auto max-w-2xl space-y-5 animate-fw-fade-up">
      {/* Top back bar */}
      <div className="flex items-center justify-between gap-2">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-stone-500 transition hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
        >
          <IconArrowLeft size={14} />
          {t('changelog.backHome')}
        </Link>
        <Link
          to="/terms"
          className="text-xs font-semibold text-stone-400 transition hover:text-stone-600 hover:underline dark:text-stone-500 dark:hover:text-stone-300"
        >
          {t('termsLink')}
        </Link>
      </div>

      {/* Hero version card */}
      <section className="rounded-3xl border border-stone-200/80 bg-white p-5 shadow-xs sm:p-6 dark:border-stone-800 dark:bg-stone-900">
        <div className="flex flex-wrap items-center gap-3">
          <BrandLogo size={44} className="shadow-xs" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-extrabold tracking-tight text-stone-900 dark:text-stone-50">
                {t('changelog.title')}
              </h1>
              <span className="inline-flex items-center rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-bold text-stone-700 tabular-nums dark:bg-stone-800 dark:text-stone-200">
                {APP_VERSION_LABEL}
              </span>
              <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-extrabold tracking-wide text-amber-800 ring-1 ring-amber-300/70 dark:bg-amber-500/20 dark:text-amber-300 dark:ring-amber-500/35">
                {APP_STAGE}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-stone-500 dark:text-stone-400">
              {t('changelog.subtitle')}
            </p>
          </div>
        </div>

        <div className="mt-4 rounded-2xl border border-amber-200/80 bg-amber-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
          {t('changelog.betaNotice')}
        </div>
      </section>

      {/* Release timeline */}
      <div className="space-y-4">
        {releases.map((rel, idx) => {
          const isLatest = idx === 0
          return (
            <article
              key={rel.version}
              className={`rounded-3xl border bg-white p-5 shadow-xs sm:p-6 dark:bg-stone-900 ${
                isLatest
                  ? 'border-orange-200/90 ring-1 ring-orange-200/50 dark:border-orange-500/40 dark:ring-orange-500/20'
                  : 'border-stone-200/80 dark:border-stone-800'
              }`}
            >
              <header className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center rounded-full bg-stone-900 px-2.5 py-0.5 text-xs font-extrabold text-white tabular-nums dark:bg-stone-100 dark:text-stone-900">
                  {rel.version}
                </span>
                <span className="inline-flex items-center rounded-full bg-amber-100/90 px-2 py-0.5 text-[10.5px] font-bold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                  {rel.stage}
                </span>
                {isLatest && (
                  <span className="inline-flex items-center rounded-full bg-orange-100 px-2 py-0.5 text-[10.5px] font-bold text-orange-700 dark:bg-orange-500/20 dark:text-orange-300">
                    {t('changelog.latestBadge')}
                  </span>
                )}
                <time className="ml-auto text-xs font-medium text-stone-400 tabular-nums dark:text-stone-500">
                  {rel.date}
                </time>
              </header>

              <h2 className="mt-3 text-base font-extrabold tracking-tight text-stone-900 sm:text-lg dark:text-stone-50">
                {rel.title}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-stone-500 dark:text-stone-400">
                {rel.summary}
              </p>

              <div className="mt-4 space-y-4">
                {rel.sections.map((sec) => {
                  const meta = sectionMeta(sec.kind, t)
                  const IconComp = meta.icon
                  return (
                    <div key={sec.kind} className="space-y-2.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${meta.pillClass}`}
                      >
                        <IconComp size={12} />
                        {meta.label}
                      </span>
                      <ul className="space-y-2.5">
                        {sec.items.map((item) => (
                          <li
                            key={item.title}
                            className="flex items-start gap-2.5 rounded-2xl bg-stone-50/85 px-3.5 py-3 dark:bg-stone-800/60"
                          >
                            <span
                              className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotClass}`}
                            />
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-bold text-stone-900 dark:text-stone-100">
                                {item.title}
                              </p>
                              <p className="mt-0.5 text-xs leading-relaxed text-stone-600 dark:text-stone-300">
                                {item.detail}
                              </p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )
                })}
              </div>
            </article>
          )
        })}
      </div>
    </div>
  )
}
