import { useState, type FormEvent } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Ban, FileWarning, KeyRound, Loader2, RefreshCw, Search, ShieldAlert, ShieldOff } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Empty, ErrorAlert, PageHeader, SectionView } from "@/components/console"
import { api, enc, type LogEntry, type Section, type SecurityResponse } from "@/lib/api"
import { time } from "@/lib/format"

const durations = ["1h", "4h", "24h", "7d", "30d"]

function BanForm() {
  const qc = useQueryClient()
  const [ip, setIp] = useState("")
  const [duration, setDuration] = useState("24h")
  const [reason, setReason] = useState("")
  const ban = useMutation({
    mutationFn: () => api.post("/bans", { ip: ip.trim(), duration, reason }),
    onSuccess: () => {
      toast.success(`${ip.trim()} banned for ${duration}`)
      setIp("")
      setReason("")
      qc.invalidateQueries({ queryKey: ["security"] })
    },
    onError: (e) => toast.error(`Ban failed: ${e.message}`),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    ban.mutate()
  }
  return (
    <form onSubmit={submit} className="grid gap-3 md:grid-cols-[1fr_8rem_1.5fr_auto] md:items-end">
      <div className="grid gap-2">
        <Label htmlFor="ban-ip">IP address</Label>
        <Input id="ban-ip" required placeholder="198.51.100.7" value={ip} onChange={(e) => setIp(e.target.value)} />
      </div>
      <div className="grid gap-2">
        <Label>Duration</Label>
        <Select value={duration} onValueChange={setDuration}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {durations.map((d) => (
              <SelectItem key={d} value={d}>
                {d}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="ban-reason">Reason</Label>
        <Input
          id="ban-reason"
          maxLength={200}
          placeholder="manual ban"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <Button type="submit" variant="destructive" disabled={ban.isPending}>
        {ban.isPending ? <Loader2 className="animate-spin" /> : <Ban />} Ban
      </Button>
    </form>
  )
}

function UnbanButton({ ip }: { ip: string }) {
  const qc = useQueryClient()
  const unban = useMutation({
    mutationFn: () => api.del(`/bans/${enc(ip)}`),
    onSuccess: () => {
      toast.success(`${ip} unbanned`)
      qc.invalidateQueries({ queryKey: ["security"] })
    },
    onError: (e) => toast.error(`Unban failed: ${e.message}`),
  })
  return (
    <Button variant="ghost" size="sm" onClick={() => unban.mutate()} disabled={unban.isPending}>
      {unban.isPending ? <Loader2 className="animate-spin" /> : <ShieldOff />} Unban
    </Button>
  )
}

function LogTable({
  section,
  search,
  empty,
}: {
  section: Section<LogEntry[]> | undefined
  search: string
  empty: string
}) {
  return (
    <SectionView section={section} what="logs">
      {(entries) => {
        const s = search.toLowerCase()
        const rows = s
          ? entries.filter((e) => e.message.toLowerCase().includes(s) || e.server.toLowerCase().includes(s))
          : entries
        return rows.length === 0 ? (
          <Empty icon={FileWarning}>{search ? "No matches." : empty}</Empty>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-36">Time</TableHead>
                <TableHead className="w-32">Server</TableHead>
                <TableHead>Message</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((e, i) => (
                <TableRow key={i}>
                  <TableCell className="text-muted-foreground text-xs">{time(e.time)}</TableCell>
                  <TableCell className="font-mono text-xs">{e.server}</TableCell>
                  <TableCell className="font-mono text-xs break-all whitespace-normal">{e.message}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )
      }}
    </SectionView>
  )
}

export function SecurityPage() {
  const q = useQuery({ queryKey: ["security"], queryFn: () => api.get<SecurityResponse>("/security") })
  const [search, setSearch] = useState("")
  const d = q.data
  const count = (s?: Section<unknown[]>) => (s?.data ? <Badge variant="secondary">{s.data.length}</Badge> : null)

  return (
    <>
      <PageHeader
        title="Security"
        description="CrowdSec bans, fail2ban, failed SSH logins and Wazuh alerts from the last 24 hours."
        actions={
          <Button variant="outline" size="sm" onClick={() => q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={q.isFetching ? "animate-spin" : ""} /> Refresh
          </Button>
        }
      />
      <ErrorAlert error={q.error?.message} />

      <Tabs defaultValue="bans">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="bans">
              <Ban /> Bans {count(d?.bans)}
            </TabsTrigger>
            <TabsTrigger value="fail2ban">
              <ShieldAlert /> fail2ban {count(d?.fail2ban)}
            </TabsTrigger>
            <TabsTrigger value="ssh">
              <KeyRound /> SSH failures {count(d?.sshFailures)}
            </TabsTrigger>
            <TabsTrigger value="siem">
              <FileWarning /> SIEM alerts {count(d?.siemAlerts)}
            </TabsTrigger>
          </TabsList>
          <div className="relative w-full sm:w-64">
            <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
            <Input
              placeholder="Filter logs…"
              className="pl-8"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        <TabsContent value="bans" className="grid gap-4">
          <Card>
            <CardHeader>
              <CardTitle>Ban an IP</CardTitle>
              <CardDescription>Adds a CrowdSec decision; every bouncer on every server blocks it.</CardDescription>
            </CardHeader>
            <CardContent>
              <BanForm />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Active bans</CardTitle>
              <CardDescription>
                Decisions from CrowdSec scenarios, the community blocklist and manual bans.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <SectionView section={d?.bans} what="ban manager">
                {(bans) =>
                  bans.length === 0 ? (
                    <Empty icon={Ban}>No active bans.</Empty>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>IP</TableHead>
                          <TableHead>Reason</TableHead>
                          <TableHead>Origin</TableHead>
                          <TableHead>Country</TableHead>
                          <TableHead>Expires in</TableHead>
                          <TableHead className="w-24" />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {bans.map((b) => (
                          <TableRow key={`${b.id}-${b.ip}`}>
                            <TableCell className="font-mono text-xs">{b.ip}</TableCell>
                            <TableCell className="max-w-72 truncate">{b.scenario ?? "–"}</TableCell>
                            <TableCell>{b.origin && <Badge variant="outline">{b.origin}</Badge>}</TableCell>
                            <TableCell>{b.country ?? "–"}</TableCell>
                            <TableCell className="tabular-nums">{b.duration ?? "–"}</TableCell>
                            <TableCell className="text-right">
                              <UnbanButton ip={b.ip} />
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )
                }
              </SectionView>
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="fail2ban">
          <Card>
            <CardContent>
              <LogTable section={d?.fail2ban} search={search} empty="No fail2ban bans in the last 24 hours." />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="ssh">
          <Card>
            <CardContent>
              <LogTable section={d?.sshFailures} search={search} empty="No failed SSH logins in the last 24 hours." />
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="siem">
          <Card>
            <CardContent>
              <LogTable section={d?.siemAlerts} search={search} empty="No Wazuh alerts in the last 24 hours." />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  )
}
