import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'

import { api, ApiError, type OrderRow, type OrdersMine } from '../lib/api.ts'
import { OrderExtras } from './OrderExtras.tsx'

// R2 "訂單" tab: my orders in both roles (買家／跑腿者 switch on one
// account), each card showing the state-machine timeline and ONLY the
// next actions the server computed for this role (next_actions comes from
// /api/orders/mine - the UI never re-implements the transition table).

const FLOW: string[] = ['accepted', 'buying', 'bought', 'at_pickup', 'picked_up', 'settled']

function StatusChips({ status }: { status: string }) {
  const { t } = useTranslation('feed')
  if (status === 'cancelled' || status === 'expired') {
    return (
      <span className="rounded-full bg-stone-200 px-2 py-0.5 text-xs font-semibold text-stone-600">
        {t(`orders.status.${status}`)}
      </span>
    )
  }
  const idx = FLOW.indexOf(status)
  return (
    <ol className="flex items-center gap-1" aria-label={t('orders.flowLabel')}>
      {FLOW.map((s, i) => (
        <li key={s} className="flex items-center">
          <span
            title={t(`orders.status.${s}`)}
            className={`inline-block h-2.5 w-2.5 rounded-full ${
              i < idx ? 'bg-emerald-500' : i === idx ? 'bg-orange-600 ring-2 ring-orange-300' : 'bg-stone-300'
            }`}
          />
          {i < FLOW.length - 1 && <span className="mx-0.5 w-2 border-t border-stone-300" />}
        </li>
      ))}
      <li className="ml-2 rounded-full bg-orange-100 px-2 py-0.5 text-xs font-semibold text-orange-800">
        {t(`orders.status.${status}`)}
      </li>
    </ol>
  )
}

function OrderCard({ row, onAct }: { row: OrderRow; onAct: (r: OrderRow, action: string, extra?: Record<string, unknown>) => Promise<void> }) {
  const { t } = useTranslation('feed')
  const [busy, setBusy] = useState(false)
  const [priceOpen, setPriceOpen] = useState(false)
  const [price, setPrice] = useState('')
  const [error, setError] = useState<string | null>(null)
  const o = row.order

  async function act(action: string, extra?: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      await onAct(row, action, extra)
      setPriceOpen(false)
      setPrice('')
    } catch (err) {
      setError(err instanceof ApiError ? t('orders.actionFailed') : t('orders.actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  const counterparty =
    row.role === 'buyer' ? row.post.runner_name : row.post.buyer_name

  return (
    <article className="rounded-lg border border-stone-200 bg-white p-3 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded bg-stone-100 px-1.5 py-0.5 text-xs text-stone-500">
          {t(row.post.kind === 'offer' ? 'orders.kindOffer' : 'orders.kindRequest')}
        </span>
        {row.post.id == null ? (
          // Private-request order (no post): link to the requests page.
          <Link to="/requests" className="font-medium text-stone-800 hover:underline">
            {row.post.body || t('orders.privateRequestTitle')}
          </Link>
        ) : (
          <Link to={`/?post=${row.post.id}`} className="font-medium text-stone-800 hover:underline">
            {row.post.store_name || row.post.body || row.post.id}
          </Link>
        )}
        <span className="ml-auto">
          <StatusChips status={o.status} />
        </span>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-stone-600 sm:grid-cols-3">
        <p>
          {row.role === 'buyer' ? t('orders.runnerLabel') : t('orders.buyerLabel')}:{' '}
          <span className="font-medium text-stone-800">{counterparty}</span>
        </p>
        <p>
          {t('orders.qtyLabel')}: <span className="font-medium text-stone-800">×{o.qty}</span>
        </p>
        {o.item_text && (
          <p>
            {t('orders.itemLabel')}: <span className="text-stone-800">{o.item_text}</span>
          </p>
        )}
        {o.meal_price_actual != null ? (
          <p>
            {t('orders.actualLabel')}:{' '}
            <span className="font-medium text-stone-800">${o.meal_price_actual}</span>
          </p>
        ) : o.meal_price_est != null ? (
          <p>
            {t('orders.estLabel')}: <span className="text-stone-800">≈${o.meal_price_est}</span>
          </p>
        ) : null}
        <p>
          {t('orders.feeLabel')}: <span className="text-stone-800">${o.fee_amount}</span>
        </p>
        {row.post.pickup_point_name && (
          <p>
            {t('orders.pickupLabel')}: <span className="text-stone-800">{row.post.pickup_point_name}</span>
          </p>
        )}
      </div>

      {o.legacy && (
        <p className="mt-1 text-xs text-stone-400">{t('orders.legacyNote')}</p>
      )}

      {row.events.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-xs text-stone-500">
            {t('orders.timeline', { count: row.events.length })}
          </summary>
          <ol className="mt-1 space-y-0.5 text-xs text-stone-500">
            {row.events.map((e) => (
              <li key={e.id}>
                <span className="text-stone-400">{new Date(e.at).toLocaleString()}</span>{' '}
                {t(`orders.events.${e.type}`, e.type)}
              </li>
            ))}
          </ol>
        </details>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {row.next_actions.map((action) =>
          action === 'mark_bought' ? (
            priceOpen ? (
              <span key={action} className="flex items-center gap-1">
                <input
                  type="number"
                  min={0}
                  value={price}
                  placeholder={t('orders.pricePlaceholder')}
                  onChange={(e) => setPrice(e.target.value)}
                  className="w-24 rounded-md border border-stone-300 bg-white px-2 py-1 text-sm"
                />
                <button
                  onClick={() => void act('mark_bought', { mealPriceActual: Math.max(0, Math.floor(Number(price)) || 0) })}
                  disabled={busy}
                  className="cursor-pointer rounded-md bg-orange-600 px-3 py-1 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                >
                  {t('orders.priceConfirm')}
                </button>
              </span>
            ) : (
              <button
                key={action}
                onClick={() => setPriceOpen(true)}
                disabled={busy}
                className="cursor-pointer rounded-md bg-orange-600 px-3 py-1 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
              >
                {t(`orders.actions.${action}`)}
              </button>
            )
          ) : (
            <button
              key={action}
              onClick={() => void act(action)}
              disabled={busy}
              className={`cursor-pointer rounded-md px-3 py-1 text-sm font-semibold disabled:opacity-50 ${
                action === 'cancel' || action === 'decline' || action === 'runner_released'
                  ? 'border border-stone-300 text-stone-600 hover:bg-stone-100'
                  : 'bg-orange-600 text-white hover:bg-orange-700'
              }`}
            >
              {t(`orders.actions.${action}`)}
            </button>
          ),
        )}
        {o.status === 'settled' && (
          <span className="text-xs text-emerald-700">{t('orders.settledNote')}</span>
        )}
      </div>

      {/* R3 Phase 5+7: review (settled) + chat (buyer/runner). */}
      <OrderExtras
        orderId={o.id}
        orderStatus={o.status}
        currentUserId={row.role === 'buyer' ? o.buyer_id : o.runner_id}
      />

      {error && <p className="mt-1 text-sm text-red-700">{error}</p>}
    </article>
  )
}

export function OrdersView({ empty }: { empty: string }) {
  const { t } = useTranslation('feed')
  const [role, setRole] = useState<'buyer' | 'runner'>('buyer')
  const [data, setData] = useState<OrdersMine | null>(null)
  const [error, setError] = useState(false)

  async function load() {
    try {
      setData(await api<OrdersMine>('/api/orders/mine'))
      setError(false)
    } catch {
      setError(true)
    }
  }

  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), 45_000)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function act(row: OrderRow, action: string, extra?: Record<string, unknown>) {
    await api(`/api/orders/${row.order.id}/transitions`, {
      method: 'POST',
      body: { action, ...extra },
    })
    await load()
  }

  const rows = data?.[role] ?? []
  const counts = data
    ? { buyer: data.buyer.length, runner: data.runner.length }
    : null

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {(['buyer', 'runner'] as const).map((r) => (
          <button
            key={r}
            onClick={() => setRole(r)}
            className={`cursor-pointer rounded-md px-3 py-1.5 text-sm font-semibold ${
              role === r ? 'bg-orange-600 text-white' : 'border border-stone-300 text-stone-600 hover:bg-stone-100'
            }`}
          >
            {t(r === 'buyer' ? 'orders.roleBuyer' : 'orders.roleRunner')}
            {counts ? ` (${counts[r]})` : ''}
          </button>
        ))}
      </div>

      {error && <p className="text-sm text-red-700">{t('orders.loadError')}</p>}
      {!error && data && rows.length === 0 && (
        <div className="space-y-2">
          <p className="text-stone-500">{empty}</p>
          <Link to="/" className="inline-block text-sm text-orange-700 hover:underline">
            {t('emptyCta.explore')}
          </Link>
        </div>
      )}
      {data && rows.length > 0 && (
        <div className="space-y-3">
          {rows.map((row) => (
            <OrderCard key={`${row.role}:${row.order.id}`} row={row} onAct={act} />
          ))}
        </div>
      )}
    </div>
  )
}
