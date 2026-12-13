import type { NodeInfo } from "@/lib/api"

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const CONNECTED_WITHIN = 3 * MINUTE

export function ago(iso: string | null | undefined): string {
  if (!iso) return ""
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < HOUR) return `${Math.max(0, Math.floor(s / MINUTE))} min ago`
  if (s < 2 * DAY) return `${Math.floor(s / HOUR)} h ago`
  return `${Math.floor(s / DAY)} d ago`
}

export function uptime(seconds: number | null | undefined): string {
  if (seconds == null) return "–"
  if (seconds < HOUR) return `${Math.floor(seconds / MINUTE)} min`
  if (seconds < 2 * DAY) return `${Math.floor(seconds / HOUR)} h`
  return `${Math.floor(seconds / DAY)} d`
}

export const pct = (v: number | null | undefined) => (v == null ? "–" : `${Math.round(v)}%`)

export const time = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })

export type Connection = { label: string; tone: "ok" | "warn" | "bad" | "muted" }

export function connection(n: NodeInfo): Connection {
  if (n.role === "management") return { label: "this server", tone: "muted" }
  if (n.handshakeAgeSeconds == null) return { label: "never connected", tone: "bad" }
  if (n.handshakeAgeSeconds < CONNECTED_WITHIN) return { label: "connected", tone: "ok" }
  return { label: `last seen ${Math.floor(n.handshakeAgeSeconds / MINUTE)} min ago`, tone: "warn" }
}
