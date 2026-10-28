import { useTranslation } from 'react-i18next'

/**
 * R1.5 static house-rules page (public). Deliberately plain wording,
 * no legal guarantees (per PM brief): no money handling by the
 * platform, parties settle directly, no quality guarantee, no abuse,
 * report/block explained.
 */
export function TermsPage() {
  const { t } = useTranslation('common')
  const items = ['item1', 'item2', 'item3', 'item4'] as const
  return (
    <div className="mx-auto max-w-prose">
      <h1 className="text-2xl font-bold">{t('terms.title')}</h1>
      <p className="mt-3 text-sm text-stone-600">{t('terms.intro')}</p>
      <ol className="mt-4 list-decimal space-y-3 pl-5 text-sm">
        {items.map((k) => (
          <li key={k}>{t(`terms.${k}`)}</li>
        ))}
      </ol>
      <p className="mt-4 text-sm text-stone-500">{t('terms.closing')}</p>
    </div>
  )
}
