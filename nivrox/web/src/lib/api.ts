// Typed client for the NCC JSON API (src/Nivrox/Api). Every route needs the auth cookie; mutations also send
// X-NCC: 1, which the backend requires as CSRF defence on top of SameSite=Strict.

export type Section<T> = { data: T | null; error: string | null; configured: boolean }

export type NodeInfo = {
  name: string
  wgIp: string
  role: string
  handshakeAgeSeconds: number | null
  managed: boolean
  created: string | null
}
export type ServerMetrics = {
  server: string
  cpuPct: number | null
  memPct: number | null
  diskPct: number | null
  uptimeSeconds: number | null
}
export type MetricPoint = { time: string; value: number }
export type LogEntry = { time: string; server: string; message: string }
export type ActiveAlert = {
  name: string
  severity: string
  summary: string
  since: string | null
  server: string | null
}
export type AppInfo = { id: string; name: string; kind: string; status: string; project: string | null }
export type GatewaySite = { id: string; name: string; online: boolean; type: string }
export type GatewayResource = { id: string; name: string; domain: string | null; authRequired: boolean | null }
export type SecurityAgent = { id: string; name: string; status: string; version: string | null }
export type BanDecision = {
  id: number | null
  ip: string
  scenario: string | null
  origin: string | null
  duration: string | null
  country: string | null
}
export type JobInfo = { id: string; kind: string; target: string; status: string; startedUnix: number; log: string }
export type FirewallInfo = { baseTcp: number[]; baseUdp: number[]; extraTcp: number[]; extraUdp: number[]; ufw: string }
export type AuditEntry = {
  time: string
  user: string
  action: string
  target: string
  ok: boolean
  detail: string | null
}
export type IntegrationState = "NotConfigured" | "Ok" | "Error"

export type Overview = {
  nodes: Section<NodeInfo[]>
  online: number
  alerts: Section<ActiveAlert[]>
  bans: Section<BanDecision[]>
  siemAgents: Section<SecurityAgent[]>
  logins: Section<LogEntry[]>
}
export type ServerRow = { node: NodeInfo; metrics: ServerMetrics | null; siem: string | null }
export type ServersResponse = { servers: Section<ServerRow[]>; metricsError: string | null }
export type ServerDetail = {
  node: NodeInfo | null
  now: ServerMetrics | null
  siemAgent: SecurityAgent | null
  cpu: MetricPoint[]
  memory: MetricPoint[]
  logins: LogEntry[]
  security: LogEntry[]
  nodeError: string | null
  metricsError: string | null
  logsError: string | null
}
export type ProviderChoice = { id: string; label: string }
export type Provider = {
  id: string
  displayName: string
  description: string
  configured: boolean
  canCreateServers: boolean
  iconSlug: string | null
  options: { locations: ProviderChoice[]; sizes: ProviderChoice[]; images: ProviderChoice[] }
}
export type ProvidersResponse = { providers: Provider[]; provisioningKey: Section<string> }
export type NewServer = {
  provider: string
  name: string
  host?: string
  port: number
  rootPassword?: string
  location?: string
  size?: string
  image?: string
  publicSsh: boolean
  publicWeb: boolean
  crowdsec: boolean
  copyAdminKeys: boolean
  openPorts: string
  newtId?: string
  newtSecret?: string
}
export type SecurityResponse = {
  bans: Section<BanDecision[]>
  fail2ban: Section<LogEntry[]>
  sshFailures: Section<LogEntry[]>
  siemAlerts: Section<LogEntry[]>
}
export type AppsResponse = {
  apps: Section<AppInfo[]>
  sites: Section<GatewaySite[]>
  resources: Section<GatewayResource[]>
  dokployUrl: string | null
  pangolinUrl: string | null
}
export type IntegrationRow = {
  name: string
  category: string
  state: IntegrationState
  detail: string | null
  iconSlug: string | null
}
export type IntegrationsResponse = { integrations: IntegrationRow[]; agentStatus: Section<string> }
export type Me = { user: string; iconBaseUrl: string }

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" }
  if (method !== "GET") headers["X-NCC"] = "1"
  if (body !== undefined) headers["Content-Type"] = "application/json"

  const res = await fetch(`/api${path}`, {
    method,
    headers,
    credentials: "same-origin",
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.status === 401) {
    window.location.href = `/login?ReturnUrl=${encodeURIComponent(window.location.pathname)}`
    throw new ApiError(401, "Signed out")
  }
  if (!res.ok) {
    const problem = await res.json().catch(() => null)
    throw new ApiError(res.status, problem?.detail ?? problem?.title ?? `${res.status} ${res.statusText}`)
  }
  return (await res.json()) as T
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body ?? {}),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
}

export const enc = encodeURIComponent

export type DnsZone = { id: string; name: string; status: string }
export type DnsRecord = {
  id: string
  type: string
  name: string
  content: string
  ttl: number
  proxied: boolean | null
  proxiable: boolean
  priority: number | null
  comment: string | null
}
export type DnsRecordBody = {
  type: string
  name: string
  content: string
  ttl: number
  proxied: boolean
  priority: number | null
  comment: string | null
}
export type DnsRecordsResponse = { zone: DnsZone; records: DnsRecord[]; inUse: string[] }

export type DomainUse = { host: string; source: string; owner: string }
export type DomainDnsStatus = "Ok" | "Missing" | "Elsewhere" | "Wildcard" | "NoZone"
export type DomainCheck = {
  host: string
  usedBy: DomainUse[]
  status: DomainDnsStatus
  zoneId: string | null
  zoneName: string | null
  records: DnsRecord[]
}
export type DnsTarget = { ipv4: string | null; ipv6: string | null; source: string }
export type DnsAssistantReport = {
  dnsConfigured: boolean
  target: DnsTarget | null
  domains: DomainCheck[]
  errors: string[]
}
