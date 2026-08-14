import type { ReactNode } from 'react'

export function Spinner({ className = '' }: { className?: string }) {
  return (
    <svg className={`size-4 animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-80" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  )
}

type ButtonProps = {
  children: ReactNode
  onClick?: () => void
  type?: 'button' | 'submit'
  variant?: 'primary' | 'ghost' | 'danger' | 'subtle'
  size?: 'sm' | 'md'
  disabled?: boolean
  title?: string
  className?: string
}

export function Button({
  children,
  onClick,
  type = 'button',
  variant = 'subtle',
  size = 'sm',
  disabled,
  title,
  className = '',
}: ButtonProps) {
  const variants = {
    primary: 'bg-sky-500 text-slate-950 hover:bg-sky-400 font-semibold shadow-sm shadow-sky-500/20',
    subtle: 'bg-white/5 text-slate-200 hover:bg-white/10 ring-1 ring-inset ring-white/10',
    ghost: 'text-slate-400 hover:text-slate-100 hover:bg-white/5',
    danger: 'text-rose-300 hover:text-rose-200 hover:bg-rose-500/10 ring-1 ring-inset ring-rose-400/20',
  }
  const sizes = { sm: 'px-2.5 py-1.5 text-xs', md: 'px-4 py-2 text-sm' }

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg transition disabled:cursor-not-allowed disabled:opacity-50 ${variants[variant]} ${sizes[size]} ${className}`}
    >
      {children}
    </button>
  )
}

export function Panel({
  title,
  subtitle,
  actions,
  children,
  tone = 'default',
}: {
  title: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  children: ReactNode
  tone?: 'default' | 'muted'
}) {
  return (
    <section
      className={`rounded-xl ring-1 ring-inset backdrop-blur-sm ${
        tone === 'muted' ? 'bg-slate-900/30 ring-white/5' : 'bg-slate-900/60 ring-white/10'
      }`}
    >
      <header className="flex items-start justify-between gap-3 border-b border-white/5 px-3.5 py-2.5">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-slate-100">{title}</h3>
          {subtitle ? <p className="mt-0.5 text-[11px] leading-4 text-slate-400">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </header>
      <div className="px-3.5 py-3">{children}</div>
    </section>
  )
}

export function Badge({
  children,
  tone = 'slate',
}: {
  children: ReactNode
  tone?: 'slate' | 'sky' | 'violet' | 'amber' | 'rose' | 'emerald'
}) {
  const tones = {
    slate: 'bg-white/5 text-slate-300 ring-white/10',
    sky: 'bg-sky-500/10 text-sky-300 ring-sky-400/20',
    violet: 'bg-violet-500/10 text-violet-300 ring-violet-400/20',
    amber: 'bg-amber-500/10 text-amber-300 ring-amber-400/20',
    rose: 'bg-rose-500/10 text-rose-300 ring-rose-400/20',
    emerald: 'bg-emerald-500/10 text-emerald-300 ring-emerald-400/20',
  }
  return (
    <span
      className={`inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[10px] leading-4 ring-1 ring-inset ${tones[tone]}`}
    >
      {children}
    </span>
  )
}

/** Shown in place of a panel's body when the engine refused the call. */
export function Denied({ message }: { message: string }) {
  return (
    <div className="rounded-lg bg-amber-500/5 px-3 py-2.5 text-xs text-amber-200/90 ring-1 ring-inset ring-amber-400/20">
      <p className="font-medium">Not available for your role</p>
      <p className="mt-1 text-amber-200/60">{message}</p>
    </div>
  )
}

export function ResultView({ text, json }: { text: string; json: unknown }) {
  if (json !== null && typeof json === 'object') {
    return (
      <pre className="scroll-thin max-h-72 overflow-auto rounded-lg bg-slate-950/70 p-3 font-mono text-[11px] leading-relaxed text-slate-300 ring-1 ring-inset ring-white/5">
        {JSON.stringify(json, null, 2)}
      </pre>
    )
  }
  return (
    <div className="scroll-thin max-h-72 overflow-auto rounded-lg bg-slate-950/50 p-3 text-xs leading-relaxed whitespace-pre-wrap text-slate-300 ring-1 ring-inset ring-white/5">
      {text || <span className="text-slate-500">No content returned.</span>}
    </div>
  )
}
