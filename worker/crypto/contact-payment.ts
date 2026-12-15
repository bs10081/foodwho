import { z } from 'zod'
import { decryptVaultJson, encryptVaultJson } from './vault.ts'

export const SETTLED_SHARE_WINDOW_MS = 24 * 3600_000

export type PaymentProfile = {
  bankCode?: string
  bankName?: string
  accountNumber?: string
  accountHolder?: string
  payNote?: string
}

export type ContactProfile = {
  phone?: string
  lineId?: string
  instagram?: string
  contactNote?: string
}

export const contactPaymentSchema = z.object({
  payment: z
    .object({
      bankCode: z.string().trim().max(10).optional(),
      bankName: z.string().trim().max(30).optional(),
      accountNumber: z.string().trim().max(32).optional(),
      accountHolder: z.string().trim().max(40).optional(),
      payNote: z.string().trim().max(120).optional(),
    })
    .optional(),
  contact: z
    .object({
      phone: z.string().trim().max(30).optional(),
      lineId: z.string().trim().max(60).optional(),
      instagram: z.string().trim().max(60).optional(),
      contactNote: z.string().trim().max(120).optional(),
    })
    .optional(),
  autoSharePayment: z.boolean().default(false),
  autoShareContact: z.boolean().default(false),
})

function stripEmpty<T extends Record<string, string | undefined>>(raw: T | undefined): T {
  const out: Record<string, string> = {}
  if (!raw) return out as T
  for (const [k, v] of Object.entries(raw)) {
    const trimmed = v?.trim()
    if (trimmed) out[k] = trimmed
  }
  return out as T
}

export type ContactPaymentVault = {
  payment: PaymentProfile
  contact: ContactProfile
}

export type LoadedContactPayment = {
  payment: PaymentProfile
  contact: ContactProfile
  autoSharePayment: boolean
  autoShareContact: boolean
  hasPayment: boolean
  hasContact: boolean
  updatedAt: number | null
}

export function hasAnyPayment(p: PaymentProfile | null | undefined): boolean {
  if (!p) return false
  return Boolean(p.bankCode || p.bankName || p.accountNumber || p.accountHolder || p.payNote)
}

export function hasAnyContact(c: ContactProfile | null | undefined): boolean {
  if (!c) return false
  return Boolean(c.phone || c.lineId || c.instagram || c.contactNote)
}

export async function loadUserContactPayment(
  env: Env,
  userId: string,
): Promise<LoadedContactPayment> {
  const empty: LoadedContactPayment = {
    payment: {},
    contact: {},
    autoSharePayment: false,
    autoShareContact: false,
    hasPayment: false,
    hasContact: false,
    updatedAt: null,
  }
  let row: {
    encrypted_payload: string
    auto_share_payment: number
    auto_share_contact: number
    updated_at: number
  } | null = null
  try {
    row = await env.DB.prepare(
      `SELECT encrypted_payload, auto_share_payment, auto_share_contact, updated_at
         FROM user_contact_payment
        WHERE user_id = ?`,
    )
      .bind(userId)
      .first()
  } catch {
    return empty
  }
  if (!row) return empty

  const decrypted = await decryptVaultJson<ContactPaymentVault>(env, row.encrypted_payload)
  const payment = decrypted?.payment ?? {}
  const contact = decrypted?.contact ?? {}
  return {
    payment,
    contact,
    autoSharePayment: Boolean(row.auto_share_payment),
    autoShareContact: Boolean(row.auto_share_contact),
    hasPayment: hasAnyPayment(payment),
    hasContact: hasAnyContact(contact),
    updatedAt: row.updated_at,
  }
}

export async function saveUserContactPayment(
  env: Env,
  userId: string,
  input: z.infer<typeof contactPaymentSchema>,
): Promise<LoadedContactPayment> {
  const vault: ContactPaymentVault = {
    payment: stripEmpty<PaymentProfile>(input.payment),
    contact: stripEmpty<ContactProfile>(input.contact),
  }
  const encrypted = await encryptVaultJson(env, vault)
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO user_contact_payment (user_id, encrypted_payload, auto_share_payment, auto_share_contact, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET
       encrypted_payload = excluded.encrypted_payload,
       auto_share_payment = excluded.auto_share_payment,
       auto_share_contact = excluded.auto_share_contact,
       updated_at = excluded.updated_at`,
  )
    .bind(
      userId,
      encrypted,
      input.autoSharePayment ? 1 : 0,
      input.autoShareContact ? 1 : 0,
      now,
    )
    .run()

  return {
    payment: vault.payment,
    contact: vault.contact,
    autoSharePayment: input.autoSharePayment,
    autoShareContact: input.autoShareContact,
    hasPayment: hasAnyPayment(vault.payment),
    hasContact: hasAnyContact(vault.contact),
    updatedAt: now,
  }
}

export type OrderShareInfoResponse = {
  orderStatus: string
  viewerRole: 'buyer' | 'runner'
  shareWindowExpired: boolean
  shareClosed: boolean
  mine: {
    hasPayment: boolean
    hasContact: boolean
    autoSharePayment: boolean
    autoShareContact: boolean
    effectivePayment: boolean
    effectiveContact: boolean
  }
  counterparty: {
    name: string
    payment: PaymentProfile | null
    contact: ContactProfile | null
    tokenbarAddress: string | null
  }
}

export async function getOrderShareInfo(
  env: Env,
  orderId: string,
  viewerId: string,
): Promise<OrderShareInfoResponse | null> {
  const order = await env.DB.prepare(
    `SELECT o.id, o.buyer_id, o.runner_id, o.status, o.updated_at,
            bu.name AS buyer_name, ru.name AS runner_name
       FROM orders o
       JOIN user bu ON bu.id = o.buyer_id
       JOIN user ru ON ru.id = o.runner_id
      WHERE o.id = ?`,
  )
    .bind(orderId)
    .first<{
      id: string
      buyer_id: string
      runner_id: string
      status: string
      updated_at: number
      buyer_name: string
      runner_name: string
    }>()
  if (!order) return null
  if (order.buyer_id !== viewerId && order.runner_id !== viewerId) return null

  const viewerIsRunner = order.runner_id === viewerId
  const counterpartyId = order.buyer_id === viewerId ? order.runner_id : order.buyer_id
  const counterpartyIsRunner = order.runner_id === counterpartyId
  const counterpartyName = order.buyer_id === viewerId ? order.runner_name : order.buyer_name

  const blocked = await env.DB.prepare(
    `SELECT 1 FROM user_blocks
      WHERE (blocker_id = ?1 AND blocked_id = ?2)
         OR (blocker_id = ?2 AND blocked_id = ?1)
      LIMIT 1`,
  )
    .bind(viewerId, counterpartyId)
    .first()
    .catch(() => null)

  const [myVault, cpVault, shareRows, cpTokenbar] = await Promise.all([
    loadUserContactPayment(env, viewerId),
    loadUserContactPayment(env, counterpartyId),
    env.DB.prepare(
      `SELECT user_id, share_payment, share_contact
         FROM order_info_shares
        WHERE order_id = ? AND user_id IN (?, ?)`,
    )
      .bind(orderId, viewerId, counterpartyId)
      .all<{ user_id: string; share_payment: number | null; share_contact: number | null }>()
      .catch(() => ({
        results: [] as { user_id: string; share_payment: number | null; share_contact: number | null }[],
      })),
    env.DB.prepare(
      `SELECT tokenbar_address
         FROM user_tokenbar_bindings
        WHERE user_id = ? AND share_with_group = 1`,
    )
      .bind(counterpartyId)
      .first<{ tokenbar_address: string }>()
      .catch(() => null),
  ])

  const myOverride = (shareRows.results ?? []).find((r) => r.user_id === viewerId)
  const cpOverride = (shareRows.results ?? []).find((r) => r.user_id === counterpartyId)

  // Payment account sharing is one-way (runner -> buyer): only the runner collects payment.
  // Contact sharing remains bidirectional when either party enables auto-share or toggles it on.
  const myEffPay = viewerIsRunner
    ? myOverride && myOverride.share_payment !== null
      ? Boolean(myOverride.share_payment)
      : myVault.autoSharePayment
    : false
  const myEffContact =
    myOverride && myOverride.share_contact !== null
      ? Boolean(myOverride.share_contact)
      : myVault.autoShareContact

  const cpEffPay = counterpartyIsRunner
    ? cpOverride && cpOverride.share_payment !== null
      ? Boolean(cpOverride.share_payment)
      : cpVault.autoSharePayment
    : false
  const cpEffContact =
    cpOverride && cpOverride.share_contact !== null
      ? Boolean(cpOverride.share_contact)
      : cpVault.autoShareContact

  const now = Date.now()
  const shareClosed = order.status === 'cancelled' || order.status === 'expired'
  const shareWindowExpired =
    order.status === 'settled' && now - order.updated_at > SETTLED_SHARE_WINDOW_MS
  const canReceive = !blocked && !shareClosed && !shareWindowExpired

  return {
    orderStatus: order.status,
    viewerRole: viewerIsRunner ? 'runner' : 'buyer',
    shareWindowExpired,
    shareClosed,
    mine: {
      hasPayment: myVault.hasPayment,
      hasContact: myVault.hasContact,
      autoSharePayment: myVault.autoSharePayment,
      autoShareContact: myVault.autoShareContact,
      effectivePayment: myVault.hasPayment && myEffPay && !shareClosed && !shareWindowExpired,
      effectiveContact: myVault.hasContact && myEffContact && !shareClosed && !shareWindowExpired,
    },
    counterparty: {
      name: counterpartyName,
      payment: canReceive && cpEffPay && cpVault.hasPayment ? cpVault.payment : null,
      contact: canReceive && cpEffContact && cpVault.hasContact ? cpVault.contact : null,
      tokenbarAddress: canReceive && cpTokenbar?.tokenbar_address ? cpTokenbar.tokenbar_address : null,
    },
  }
}
