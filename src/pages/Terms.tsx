import { useTranslation } from 'react-i18next'

/**
 * P0-4 terms page (public). Beta-labelled: the platform is positioned
 * as an intermediary (NOT a blanket disclaimer), with prohibited items,
 * the adult declaration, the abandoned-order warning, and the direct
 * payment rule. Wording is Beta and not professionally reviewed (PM
 * decision 2026-11-01).
 */
export function TermsPage() {
  const { t } = useTranslation('common')
  const items = ['item1', 'item2', 'item3', 'item4', 'item5', 'item6', 'item7'] as const
  return (
    <div className="mx-auto max-w-prose">
      <h1 className="text-2xl font-bold">{t('terms.title')}</h1>
      <p className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900">{t('terms.beta')}</p>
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
