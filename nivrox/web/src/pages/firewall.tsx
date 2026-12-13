import { useState, type FormEvent } from "react"
import { useSearchParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Flame, Loader2, Lock, Plus, RotateCcw, Save, X } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Empty, ErrorAlert, PageHeader } from "@/components/console"
import { api, enc, type FirewallInfo, type ServersResponse } from "@/lib/api"

type Proto = "tcp" | "udp"
const MAX_PORT = 65535
const sorted = (ports: number[]) => [...ports].sort((a, b) => a - b)
const same = (a: number[], b: number[]) => sorted(a).join() === sorted(b).join()

function PortList({
  title,
  base,
  extra,
  onRemove,
}: {
  title: string
  base: number[]
  extra: number[]
  onRemove: (p: number) => void
}) {
  return (
    <div className="grid gap-2">
      <Label>{title}</Label>
      <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border p-2">
        {sorted(base).map((p) => (
          <Tooltip key={`b${p}`}>
            <TooltipTrigger asChild>
              <Badge variant="secondary" className="font-mono">
                <Lock /> {p}
              </Badge>
            </TooltipTrigger>
            <TooltipContent>Base port, managed by the installer</TooltipContent>
          </Tooltip>
        ))}
        {sorted(extra).map((p) => (
          <Badge key={`e${p}`} variant="outline" className="pr-1 font-mono">
            {p}
            <button
              type="button"
              onClick={() => onRemove(p)}
              className="hover:bg-muted rounded-sm p-0.5"
              aria-label={`Close port ${p}`}
            >
              <X className="size-3" />
            </button>
          </Badge>
        ))}
        {base.length + extra.length === 0 && <span className="text-muted-foreground text-xs">None open</span>}
      </div>
    </div>
  )
}

function FirewallEditor({ server }: { server: string }) {
  const qc = useQueryClient()
  const fw = useQuery({
    queryKey: ["firewall", server],
    queryFn: () => api.get<FirewallInfo>(`/firewall/${enc(server)}`),
  })
  // unsaved edits; null means "what the server has", so fresh data shows up without syncing state in an effect
  const [draft, setDraft] = useState<{ tcp: number[]; udp: number[] } | null>(null)
  const [port, setPort] = useState("")
  const [proto, setProto] = useState<Proto>("tcp")
  const tcp = draft?.tcp ?? fw.data?.extraTcp ?? []
  const udp = draft?.udp ?? fw.data?.extraUdp ?? []
  const setTcp = (next: number[]) => setDraft({ tcp: next, udp })
  const setUdp = (next: number[]) => setDraft({ tcp, udp: next })
  const reset = () => setDraft(null)

  const apply = useMutation({
    mutationFn: () => api.put<FirewallInfo>(`/firewall/${enc(server)}`, { tcp, udp }),
    onSuccess: (data) => {
      qc.setQueryData(["firewall", server], data)
      setDraft(null)
      toast.success(`Firewall of ${server} updated`)
    },
    onError: (e) => toast.error(`Firewall update failed: ${e.message}`),
  })

  const add = (e: FormEvent) => {
    e.preventDefault()
    const p = Number(port)
    if (!Number.isInteger(p) || p < 1 || p > MAX_PORT) return
    const [list, setList] = proto === "tcp" ? [tcp, setTcp] : [udp, setUdp]
    const base = proto === "tcp" ? fw.data?.baseTcp : fw.data?.baseUdp
    if (!list.includes(p) && !base?.includes(p)) setList([...list, p])
    setPort("")
  }

  if (fw.isLoading) return <Skeleton className="h-64 w-full" />
  if (fw.error) return <ErrorAlert title="Couldn't read the firewall" error={fw.error.message} />
  if (!fw.data) return null
  const dirty = !same(tcp, fw.data.extraTcp) || !same(udp, fw.data.extraUdp)

  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_1fr]">
      <Card>
        <CardHeader>
          <CardTitle>Open ports on {server}</CardTitle>
          <CardDescription>
            Locked ports (SSH, web, WireGuard…) come from the installer. Extra ports are yours to open and close.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <PortList
            title="TCP"
            base={fw.data.baseTcp}
            extra={tcp}
            onRemove={(p) => setTcp(tcp.filter((x) => x !== p))}
          />
          <PortList
            title="UDP"
            base={fw.data.baseUdp}
            extra={udp}
            onRemove={(p) => setUdp(udp.filter((x) => x !== p))}
          />
          <form onSubmit={add} className="flex items-end gap-2">
            <div className="grid flex-1 gap-2">
              <Label htmlFor="port">Open a port</Label>
              <Input
                id="port"
                type="number"
                min={1}
                max={MAX_PORT}
                placeholder="8443"
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </div>
            <Select value={proto} onValueChange={(v) => setProto(v as Proto)}>
              <SelectTrigger className="w-24">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="tcp">TCP</SelectItem>
                <SelectItem value="udp">UDP</SelectItem>
              </SelectContent>
            </Select>
            <Button type="submit" variant="outline">
              <Plus /> Add
            </Button>
          </form>
        </CardContent>
        <CardFooter className="justify-end gap-2">
          <Button variant="ghost" onClick={reset} disabled={!dirty || apply.isPending}>
            <RotateCcw /> Reset
          </Button>
          <Button onClick={() => apply.mutate()} disabled={!dirty || apply.isPending}>
            {apply.isPending ? <Loader2 className="animate-spin" /> : <Save />} Apply
          </Button>
        </CardFooter>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>ufw status</CardTitle>
          <CardDescription>What the server reports right now.</CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="bg-muted max-h-96 overflow-auto rounded-md p-3 font-mono text-xs">{fw.data.ufw || "–"}</pre>
        </CardContent>
      </Card>
    </div>
  )
}

export function FirewallPage() {
  const [params, setParams] = useSearchParams()
  const servers = useQuery({ queryKey: ["servers"], queryFn: () => api.get<ServersResponse>("/servers") })
  const managed = (servers.data?.servers.data ?? []).filter((r) => r.node.managed).map((r) => r.node.name)
  const wanted = params.get("server")
  const server = wanted && managed.includes(wanted) ? wanted : managed[0]

  return (
    <>
      <PageHeader
        title="Firewall"
        description="Per-server ufw rules, applied through the host agent."
        actions={
          managed.length > 0 && (
            <Select value={server} onValueChange={(v) => setParams({ server: v })}>
              <SelectTrigger className="w-48">
                <SelectValue placeholder="Choose a server" />
              </SelectTrigger>
              <SelectContent>
                {managed.map((n) => (
                  <SelectItem key={n} value={n}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        }
      />
      <ErrorAlert error={servers.error?.message} />
      <ErrorAlert title="Host agent unavailable" error={servers.data?.servers.error} />
      {servers.isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : server ? (
        <FirewallEditor key={server} server={server} />
      ) : (
        !servers.data?.servers.error && <Empty icon={Flame}>No managed servers yet.</Empty>
      )}
    </>
  )
}
