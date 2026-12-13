import { useEffect, useState, type ReactNode } from "react"
import { AlertCircle, PlugZap, type LucideIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useMe } from "@/hooks/use-me"
import type { Section } from "@/lib/api"
import { cn } from "@/lib/utils"

/** Page title (sets "… · NCC" in the tab), description and actions on the right. */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string
  description?: ReactNode
  actions?: ReactNode
}) {
  useEffect(() => {
    document.title = `${title} · NCC`
  }, [title])
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-muted-foreground text-sm">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  )
}

export function ErrorAlert({ title = "Couldn't load", error }: { title?: string; error: string | null | undefined }) {
  if (!error) return null
  return (
    <Alert variant="destructive">
      <AlertCircle />
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  )
}

export function NotConnected({ what }: { what: string }) {
  return (
    <div className="text-muted-foreground flex items-center gap-3 rounded-lg border border-dashed p-4 text-sm">
      <PlugZap className="size-4 shrink-0" />
      <span>
        No {what} integration is configured. Add its settings with{" "}
        <code className="font-mono">install-nivrox.sh --configure</code>.
      </span>
    </div>
  )
}

/** Renders a backend section: not configured, error, or its data. */
export function SectionView<T>({
  section,
  what,
  children,
}: {
  section: Section<T> | undefined
  what: string
  children: (data: T) => ReactNode
}) {
  if (!section) return <Skeleton className="h-24 w-full" />
  if (!section.configured) return <NotConnected what={what} />
  if (section.error) return <ErrorAlert title={`${what} unavailable`} error={section.error} />
  return <>{section.data !== null && children(section.data)}</>
}

export function Empty({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <div className="text-muted-foreground flex flex-col items-center justify-center gap-2 py-10 text-center text-sm">
      <Icon className="size-8 opacity-40" />
      {children}
    </div>
  )
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
}: {
  label: string
  value: ReactNode
  hint?: ReactNode
  icon: LucideIcon
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription className="flex items-center justify-between">
          {label}
          <Icon className="text-primary size-4" />
        </CardDescription>
        <CardTitle className="text-3xl font-semibold tabular-nums">{value}</CardTitle>
      </CardHeader>
      {hint && <CardContent className="text-muted-foreground text-xs">{hint}</CardContent>}
    </Card>
  )
}

export type Tone = "ok" | "warn" | "bad" | "muted"

const toneClass: Record<Tone, string> = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  bad: "bg-red-500",
  muted: "bg-zinc-400",
}

export function StatusBadge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <Badge variant="outline" className="gap-1.5 font-normal">
      <span className={cn("size-1.5 rounded-full", toneClass[tone])} />
      {children}
    </Badge>
  )
}

/** Product logo from Dashboard Icons (or ICON_BASE_URL; "off" disables remote logos), lucide icon as fallback. */
export function ProductIcon({
  slug,
  fallback: Fallback,
  className = "size-5",
}: {
  slug?: string | null
  fallback: LucideIcon
  className?: string
}) {
  const { data: me } = useMe()
  const [failed, setFailed] = useState(false)
  const base = me?.iconBaseUrl
  if (!slug || !base || base.toLowerCase() === "off" || failed)
    return <Fallback className={cn(className, "text-muted-foreground")} />
  return (
    <img
      src={`${base.replace(/\/$/, "")}/${encodeURIComponent(slug)}.svg`}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      className={cn(className, "object-contain")}
      onError={() => setFailed(true)}
    />
  )
}

const USAGE_CRITICAL_PCT = 90
const USAGE_WARNING_PCT = 75

export function UsageBar({ value }: { value: number | null | undefined }) {
  if (value == null) return <span className="text-muted-foreground">–</span>
  const tone = value >= USAGE_CRITICAL_PCT ? "bg-red-500" : value >= USAGE_WARNING_PCT ? "bg-amber-500" : "bg-primary"
  return (
    <div className="flex items-center gap-2">
      <div className="bg-muted h-1.5 w-16 overflow-hidden rounded-sm">
        <div className={cn("h-full rounded-sm", tone)} style={{ width: `${Math.min(100, value)}%` }} />
      </div>
      <span className="text-muted-foreground w-9 text-right text-xs tabular-nums">{Math.round(value)}%</span>
    </div>
  )
}
