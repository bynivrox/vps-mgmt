import type { DnsRecordBody } from "@/lib/api"

export const TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "NS"]
export const PROXIABLE = ["A", "AAAA", "CNAME"]
export const AUTO_TTL = 1
export const TTLS = [
  { value: AUTO_TTL, label: "Auto" },
  { value: 60, label: "1 min" },
  { value: 300, label: "5 min" },
  { value: 1800, label: "30 min" },
  { value: 3600, label: "1 hour" },
  { value: 86400, label: "1 day" },
]
export const DEFAULT_MX_PRIORITY = 10
export const CLOUDFLARE_ORANGE = "text-[#f38020]"

export const contentHint: Record<string, { label: string; placeholder: string }> = {
  A: { label: "IPv4 address", placeholder: "203.0.113.10" },
  AAAA: { label: "IPv6 address", placeholder: "2001:db8::10" },
  CNAME: { label: "Target", placeholder: "app.example.com" },
  TXT: { label: "Content", placeholder: "v=spf1 include:_spf.example.com ~all" },
  MX: { label: "Mail server", placeholder: "mail.example.com" },
  NS: { label: "Name server", placeholder: "ns1.example.com" },
}

/** "www.example.com" in zone "example.com" shows as "www"; the apex shows as "@". */
export const relative = (name: string, zone: string) =>
  name === zone ? "@" : name.endsWith(`.${zone}`) ? name.slice(0, -zone.length - 1) : name

export const ttlLabel = (ttl: number) => TTLS.find((t) => t.value === ttl)?.label ?? `${ttl} s`

export const emptyRecord = (): DnsRecordBody => ({
  type: "A",
  name: "",
  content: "",
  ttl: AUTO_TTL,
  proxied: false,
  priority: null,
  comment: null,
})
