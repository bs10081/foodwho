import { useTranslation } from 'react-i18next'
import { IconShield } from '../components/Icons.tsx'

export function TermsPage() {
  const { t } = useTranslation('common')
  const items = ['item1', 'item2', 'item3', 'item4', 'item5', 'item6', 'item7'] as const
  return (
    <div className="mx-auto max-w-2xl animate-fw-fade-up">
      <div className="rounded-3xl border border-stone-200/80 bg-white p-6 shadow-xs sm:p-8">
        <div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-orange-50 text-orange-600">
            <IconShield size={20} />
          </span>
          <h1 className="text-xl font-extrabold tracking-tight text-stone-900">{t('terms.title')}</h1>
        </div>
        <p className="mt-4 rounded-2xl bg-amber-50 p-3.5 text-xs font-medium leading-relaxed text-amber-900 ring-1 ring-amber-200/70">
          {t('terms.beta')}
        </p>
        <p className="mt-4 text-sm leading-relaxed text-stone-600">{t('terms.intro')}</p>
        <ol className="mt-4 list-decimal space-y-3 pl-5 text-sm leading-relaxed text-stone-800">
          {items.map((k) => (
            <li key={k}>{t(`terms.${k}`)}</li>
          ))}
        </ol>
        <p className="mt-5 border-t border-stone-100 pt-4 text-xs text-stone-500">
          {t('terms.closing')}
        </p>
      </div>
    </div>
  )
}
