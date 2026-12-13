import { Link } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { BellRing, Ban, KeyRound, RefreshCw, Server, ShieldCheck } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { DnsAssistant } from "@/components/dns-assistant"
import { Empty, ErrorAlert, PageHeader, SectionView, StatCard, StatusBadge } from "@/components/console"
import { api, type Overview } from "@/lib/api"
import { ago, connection, time } from "@/lib/format"

const severityVariant = (s: string) => (s === "critical" ? "destructive" : s === "warning" ? "default" : "secondary")

export function OverviewPage() {
  const q = useQuery({ queryKey: ["overview"], queryFn: () => api.get<Overview>("/overview") })
  const o = q.data
  const nodes = o?.nodes.data ?? []
  const firing = o?.alerts.data?.length
  const activeAgents = o?.siemAgents.data?.filter((a) => a.status === "active").length

  return (
    <>
      <PageHeader
        title="Overview"
        description="Health of every server, app and security tool at a glance."
        actions={
          <Button variant="outline" size="sm" onClick={() => q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={q.isFetching ? "animate-spin" : ""} /> Refresh
          </Button>
        }
      />
      <ErrorAlert error={q.error?.message} />
      <ErrorAlert title="Host agent unavailable" error={o?.nodes.error} />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Servers"
          icon={Server}
          value={o ? nodes.length : "–"}
          hint={o && `${o.online} reporting metrics`}
        />
        <StatCard
          label="Firing alerts"
          icon={BellRing}
          value={o?.alerts.configured ? (firing ?? "–") : "–"}
          hint={o && (o.alerts.configured ? "from Grafana alerting" : "alerts not connected")}
        />
        <StatCard
          label="Banned IPs"
          icon={Ban}
          value={o?.bans.configured ? (o.bans.data?.length ?? "–") : "–"}
          hint={o && (o.bans.configured ? "CrowdSec decisions" : "CrowdSec not connected")}
        />
        <StatCard
          label="SIEM agents"
          icon={ShieldCheck}
          value={o?.siemAgents.configured ? `${activeAgents ?? 0}/${o.siemAgents.data?.length ?? 0}` : "–"}
          hint={o && (o.siemAgents.configured ? "active / enrolled in Wazuh" : "Wazuh not connected")}
        />
      </div>

      <DnsAssistant compact />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Firing alerts</CardTitle>
            <CardDescription>Alert rules that are firing right now.</CardDescription>
          </CardHeader>
          <CardContent>
            <SectionView section={o?.alerts} what="alerts">
              {(alerts) =>
                alerts.length === 0 ? (
                  <Empty icon={BellRing}>All quiet. No alerts are firing.</Empty>
                ) : (
                  <ul className="divide-y">
                    {alerts.map((a, i) => (
                      <li key={`${a.name}-${i}`} className="flex items-start justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-sm font-medium">
                            {a.name}
                            <Badge variant={severityVariant(a.severity)}>{a.severity}</Badge>
                          </div>
                          <p className="text-muted-foreground truncate text-sm">{a.summary}</p>
                        </div>
                        <span className="text-muted-foreground shrink-0 text-xs">
                          {a.server && <span className="mr-2 font-mono">{a.server}</span>}
                          {ago(a.since)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )
              }
            </SectionView>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>SSH logins</CardTitle>
            <CardDescription>Successful logins on any server in the last 24 hours.</CardDescription>
          </CardHeader>
          <CardContent>
            <SectionView section={o?.logins} what="logs">
              {(logins) =>
                logins.length === 0 ? (
                  <Empty icon={KeyRound}>No SSH logins in the last 24 hours.</Empty>
                ) : (
                  <ul className="divide-y text-sm">
                    {logins.map((l, i) => (
                      <li key={i} className="flex items-baseline gap-3 py-2">
                        <span className="text-muted-foreground w-28 shrink-0 text-xs">{time(l.time)}</span>
                        <span className="w-24 shrink-0 truncate font-mono text-xs">{l.server}</span>
                        <span className="truncate">{l.message}</span>
                      </li>
                    ))}
                  </ul>
                )
              }
            </SectionView>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Servers</CardTitle>
          <CardDescription>WireGuard peers on the management network.</CardDescription>
        </CardHeader>
        <CardContent>
          {nodes.length === 0 ? (
            <Empty icon={Server}>{o?.nodes.error ? "Server list unavailable." : "No servers yet."}</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>WireGuard IP</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Connection</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {nodes.map((n) => {
                  const c = connection(n)
                  return (
                    <TableRow key={n.name}>
                      <TableCell>
                        <Link to={`/servers/${encodeURIComponent(n.name)}`} className="font-medium hover:underline">
                          {n.name}
                        </Link>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{n.wgIp}</TableCell>
                      <TableCell className="capitalize">{n.role}</TableCell>
                      <TableCell>
                        <StatusBadge tone={c.tone}>{c.label}</StatusBadge>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  )
}
