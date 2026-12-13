import { useState } from "react"
import { Link, useParams } from "react-router-dom"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts"
import { Activity, Clock, Cpu, Flame, HardDrive, MemoryStick } from "lucide-react"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Empty, ErrorAlert, PageHeader, StatCard, StatusBadge } from "@/components/console"
import { api, enc, type LogEntry, type MetricPoint, type ServerDetail } from "@/lib/api"
import { connection, pct, time, uptime } from "@/lib/format"

const ranges = [
  { hours: 6, label: "6 h" },
  { hours: 24, label: "24 h" },
  { hours: 168, label: "7 d" },
]

function MetricChart({
  title,
  points,
  color,
  hours,
}: {
  title: string
  points: MetricPoint[]
  color: string
  hours: number
}) {
  const config = { value: { label: title, color } } satisfies ChartConfig
  const data = points.map((p) => ({ t: new Date(p.time).getTime(), value: Math.round(p.value * 10) / 10 }))
  const tick = (t: number) =>
    new Date(t).toLocaleString(undefined, hours > 24 ? { weekday: "short" } : { hour: "2-digit", minute: "2-digit" })
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>Percent used, last {ranges.find((r) => r.hours === hours)?.label}.</CardDescription>
      </CardHeader>
      <CardContent>
        {data.length === 0 ? (
          <Empty icon={Activity}>No data for this range.</Empty>
        ) : (
          <ChartContainer config={config} className="aspect-auto h-56 w-full">
            <AreaChart data={data} margin={{ left: 0, right: 8 }}>
              <defs>
                <linearGradient id={`fill-${title}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--color-value)" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="var(--color-value)" stopOpacity={0.05} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={tick}
                tickLine={false}
                axisLine={false}
                minTickGap={40}
              />
              <YAxis domain={[0, 100]} tickFormatter={(v) => `${v}%`} tickLine={false} axisLine={false} width={40} />
              <ChartTooltip
                content={<ChartTooltipContent labelFormatter={(_, p) => new Date(p[0]?.payload.t).toLocaleString()} />}
              />
              <Area
                dataKey="value"
                type="monotone"
                stroke="var(--color-value)"
                fill={`url(#fill-${title})`}
                strokeWidth={2}
              />
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}

function LogCard({
  title,
  description,
  entries,
  empty,
}: {
  title: string
  description: string
  entries: LogEntry[]
  empty: string
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {entries.length === 0 ? (
          <p className="text-muted-foreground text-sm">{empty}</p>
        ) : (
          <ul className="max-h-80 divide-y overflow-auto text-sm">
            {entries.map((e, i) => (
              <li key={i} className="flex gap-3 py-2">
                <span className="text-muted-foreground w-28 shrink-0 text-xs">{time(e.time)}</span>
                <span className="font-mono text-xs break-all">{e.message}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

export function ServerDetailPage() {
  const { name = "" } = useParams()
  const [hours, setHours] = useState(6)
  const q = useQuery({
    queryKey: ["server", name, hours],
    queryFn: () => api.get<ServerDetail>(`/servers/${enc(name)}?hours=${hours}`),
    placeholderData: keepPreviousData,
  })
  const d = q.data
  const conn = d?.node && connection(d.node)

  return (
    <>
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link to="/servers">Servers</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{name}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <PageHeader
        title={name}
        description={
          d?.node ? (
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-mono">{d.node.wgIp}</span> · <span className="capitalize">{d.node.role}</span>
              {conn && <StatusBadge tone={conn.tone}>{conn.label}</StatusBadge>}
              {d.siemAgent && (
                <StatusBadge tone={d.siemAgent.status === "active" ? "ok" : "warn"}>
                  Wazuh {d.siemAgent.status}
                </StatusBadge>
              )}
            </span>
          ) : undefined
        }
        actions={
          <>
            <Tabs value={String(hours)} onValueChange={(v) => setHours(Number(v))}>
              <TabsList>
                {ranges.map((r) => (
                  <TabsTrigger key={r.hours} value={String(r.hours)}>
                    {r.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {d?.node?.managed && (
              <Button variant="outline" size="sm" asChild>
                <Link to={`/firewall?server=${enc(name)}`}>
                  <Flame /> Firewall
                </Link>
              </Button>
            )}
          </>
        }
      />
      <ErrorAlert error={q.error?.message} />
      <ErrorAlert title="Host agent unavailable" error={d?.nodeError} />
      {d && !d.node && !d.nodeError && (
        <ErrorAlert title="Unknown server" error={`No server named ${name} is on the network.`} />
      )}
      <ErrorAlert title="Metrics unavailable" error={d?.metricsError} />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="CPU" icon={Cpu} value={pct(d?.now?.cpuPct)} />
        <StatCard label="Memory" icon={MemoryStick} value={pct(d?.now?.memPct)} />
        <StatCard label="Disk /" icon={HardDrive} value={pct(d?.now?.diskPct)} />
        <StatCard label="Uptime" icon={Clock} value={uptime(d?.now?.uptimeSeconds)} />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <MetricChart title="CPU" points={d?.cpu ?? []} color="var(--chart-1)" hours={hours} />
        <MetricChart title="Memory" points={d?.memory ?? []} color="var(--chart-2)" hours={hours} />
      </div>

      <ErrorAlert title="Logs unavailable" error={d?.logsError} />
      <div className="grid gap-4 xl:grid-cols-2">
        <LogCard
          title="SSH logins"
          description="Successful logins in this range."
          entries={d?.logins ?? []}
          empty="No logins."
        />
        <LogCard
          title="Security events"
          description="fail2ban bans and Wazuh alerts in this range."
          entries={d?.security ?? []}
          empty="Nothing suspicious."
        />
      </div>
    </>
  )
}
