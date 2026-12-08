import { useCallback, useState, type ReactNode } from 'react'
import { ToastContext, type ToastKind } from '../lib/toast-context.ts'
import { IconCheck, IconX } from './Icons.tsx'

type ToastItem = { id: number; kind: ToastKind; text: string }

let nextToastId = 1

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])

  const dismiss = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const toast = useCallback(
    (text: string, kind: ToastKind = 'success') => {
      const id = nextToastId++
      setItems((prev) => [...prev.slice(-2), { id, kind, text }])
      setTimeout(() => dismiss(id), 3200)
    },
    [dismiss],
  )

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex flex-col items-center gap-2 px-4 md:bottom-6"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className={`animate-fw-pop pointer-events-auto flex max-w-sm items-center gap-2.5 rounded-full px-4 py-2.5 text-sm font-medium shadow-lg ring-1 ${
              item.kind === 'error'
                ? 'bg-red-950 text-white ring-red-800/40'
                : item.kind === 'info'
                  ? 'bg-stone-900 text-white ring-stone-700/50'
                  : 'bg-stone-900 text-white ring-emerald-500/30'
            }`}
          >
            {item.kind === 'success' && (
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
                <IconCheck size={13} />
              </span>
            )}
            <span className="leading-snug">{item.text}</span>
            <button
              type="button"
              onClick={() => dismiss(item.id)}
              className="ml-1 cursor-pointer rounded-full p-0.5 text-stone-400 hover:text-white"
              aria-label="Close"
            >
              <IconX size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}
