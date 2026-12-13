import { useState } from "react"
import { useSearchParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { Cloud, CloudOff, Globe, MoreHorizontal, Pencil, Plus, RefreshCw, Search, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Empty, ErrorAlert, PageHeader, ProductIcon, SectionView } from "@/components/console"
import { DnsAssistant } from "@/components/dns-assistant"
import { DeleteDialog, RecordDialog } from "@/components/dns-dialogs"
import { api, enc, type DnsRecord, type DnsRecordsResponse, type DnsZone, type Section } from "@/lib/api"
import { CLOUDFLARE_ORANGE, TYPES, relative, ttlLabel } from "@/lib/dns"

function ProxyCell({ record }: { record: DnsRecord }) {
  if (record.proxied == null || !record.proxiable) return <span className="text-muted-foreground">–</span>
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="flex items-center gap-1.5 text-xs">
          {record.proxied ? (
            <Cloud className={`size-4 ${CLOUDFLARE_ORANGE}`} />
          ) : (
            <CloudOff className="text-muted-foreground size-4" />
          )}
          {record.proxied ? "Proxied" : "DNS only"}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {record.proxied ? "Traffic goes through Cloudflare" : "Resolves straight to the server"}
      </TooltipContent>
    </Tooltip>
  )
}

function Records({ zone, initialSearch }: { zone: DnsZone; initialSearch: string }) {
  const q = useQuery({
    queryKey: ["dns-records", zone.id],
    queryFn: () => api.get<DnsRecordsResponse>(`/dns/zones/${enc(zone.id)}/records`),
  })
  const [search, setSearch] = useState(initialSearch)
  const [type, setType] = useState("all")
  const [editing, setEditing] = useState<DnsRecord | null>(null)
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState<DnsRecord | null>(null)
  const inUse = q.data?.inUse ?? []

  const s = search.trim().toLowerCase()
  const rows = (q.data?.records ?? []).filter(
    (r) =>
      (type === "all" || r.type === type) &&
      (!s || [r.name, r.content, r.comment ?? ""].some((v) => v.toLowerCase().includes(s))),
  )

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            placeholder="Filter by name or content…"
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Select value={type} onValueChange={setType}>
          <SelectTrigger className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All types</SelectItem>
            {TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {t}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="ml-auto flex gap-2">
          <Button variant="outline" size="sm" onClick={() => q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={q.isFetching ? "animate-spin" : ""} /> Refresh
          </Button>
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus /> Add record
          </Button>
        </div>
      </div>

      <ErrorAlert title="Couldn't load records" error={q.error?.message} />

      <Card className="py-0">
        <CardContent className="px-0">
          {q.isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : rows.length === 0 ? (
            <Empty icon={Globe}>{s || type !== "all" ? "No matching records." : "This zone has no records yet."}</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-20 pl-4">Type</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Content</TableHead>
                  <TableHead>Proxy</TableHead>
                  <TableHead>TTL</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="pl-4">
                      <Badge variant="secondary" className="font-mono">
                        {r.type}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2 font-mono text-xs">
                        {relative(r.name, zone.name)}
                        {inUse.includes(r.name.toLowerCase()) && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Badge variant="outline" className="text-primary border-primary/40 font-sans">
                                in use
                              </Badge>
                            </TooltipTrigger>
                            <TooltipContent>Used by Pangolin, Dokploy, Grafana or this console</TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                      {r.comment && <div className="text-muted-foreground text-xs">{r.comment}</div>}
                    </TableCell>
                    <TableCell className="max-w-md">
                      <span className="block truncate font-mono text-xs" title={r.content}>
                        {r.priority != null && <span className="text-muted-foreground mr-1.5">{r.priority}</span>}
                        {r.content}
                      </span>
                    </TableCell>
                    <TableCell>
                      <ProxyCell record={r} />
                    </TableCell>
                    <TableCell className="text-xs tabular-nums">{ttlLabel(r.ttl)}</TableCell>
                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${r.name}`}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setEditing(r)}>
                            <Pencil /> Edit
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(r)}>
                            <Trash2 /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {(adding || editing) && (
        <RecordDialog
          key={editing?.id ?? "new"}
          zone={zone}
          record={editing}
          inUse={inUse}
          open
          onOpenChange={(o) => {
            if (!o) {
              setAdding(false)
              setEditing(null)
            }
          }}
        />
      )}
      <DeleteDialog zone={zone} record={deleting} inUse={inUse} onClose={() => setDeleting(null)} />
    </>
  )
}

export function DnsPage() {
  const [params, setParams] = useSearchParams()
  const zones = useQuery({ queryKey: ["dns-zones"], queryFn: () => api.get<Section<DnsZone[]>>("/dns/zones") })
  const list = zones.data?.data ?? []
  const zone = list.find((z) => z.id === params.get("zone")) ?? list[0]

  return (
    <>
      <PageHeader
        title="DNS"
        description={
          <span className="flex items-center gap-1.5">
            <ProductIcon slug="cloudflare" fallback={Globe} className="size-4" /> Records in your Cloudflare zones.
            Every change is written to the audit log.
          </span>
        }
        actions={
          list.length > 0 && (
            <Select value={zone?.id} onValueChange={(v) => setParams({ zone: v })}>
              <SelectTrigger className="w-56">
                <SelectValue placeholder="Choose a zone" />
              </SelectTrigger>
              <SelectContent>
                {list.map((z) => (
                  <SelectItem key={z.id} value={z.id}>
                    {z.name}
                    {z.status !== "active" && <span className="text-muted-foreground ml-1 text-xs">({z.status})</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        }
      />
      <ErrorAlert error={zones.error?.message} />
      <DnsAssistant />
      <SectionView section={zones.data} what="DNS">
        {(z) =>
          z.length === 0 ? (
            <Empty icon={Globe}>
              The Cloudflare token can't see any zones. Give it Zone → Zone → Read and Zone → DNS → Edit for your zones.
            </Empty>
          ) : (
            zone && <Records key={zone.id} zone={zone} initialSearch={params.get("q") ?? ""} />
          )
        }
      </SectionView>
    </>
  )
}
