import { Link, useNavigate } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Flame, MoreHorizontal, Plus, RefreshCw, Server, Trash2 } from "lucide-react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Empty, ErrorAlert, PageHeader, StatusBadge, UsageBar } from "@/components/console"
import { api, enc, type ServerRow, type ServersResponse } from "@/lib/api"
import { connection, uptime } from "@/lib/format"

function RemoveServer({ row }: { row: ServerRow }) {
  const qc = useQueryClient()
  const remove = useMutation({
    mutationFn: () => api.del(`/servers/${enc(row.node.name)}`),
    onSuccess: () => {
      toast.success(`${row.node.name} removed`)
      qc.invalidateQueries({ queryKey: ["servers"] })
    },
    onError: (e) => toast.error(`Remove failed: ${e.message}`),
  })
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <DropdownMenuItem variant="destructive" onSelect={(e) => e.preventDefault()}>
          <Trash2 /> Remove
        </DropdownMenuItem>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {row.node.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            This removes the server's WireGuard peer and its monitoring targets. The VPS itself keeps running; delete it
            at your provider if you no longer need it.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>
            Remove server
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ServersPage() {
  const navigate = useNavigate()
  const q = useQuery({ queryKey: ["servers"], queryFn: () => api.get<ServersResponse>("/servers") })
  const rows = q.data?.servers.data ?? []

  return (
    <>
      <PageHeader
        title="Servers"
        description="Every VPS on the private WireGuard network, with live load from Prometheus."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => q.refetch()} disabled={q.isFetching}>
              <RefreshCw className={q.isFetching ? "animate-spin" : ""} /> Refresh
            </Button>
            <Button size="sm" asChild>
              <Link to="/servers/new">
                <Plus /> Add server
              </Link>
            </Button>
          </>
        }
      />
      <ErrorAlert error={q.error?.message} />
      <ErrorAlert title="Host agent unavailable" error={q.data?.servers.error} />
      <ErrorAlert title="Metrics unavailable" error={q.data?.metricsError} />

      <Card className="py-0">
        <CardContent className="px-0">
          {q.isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : rows.length === 0 ? (
            <Empty icon={Server}>
              No servers yet.{" "}
              <Link to="/servers/new" className="underline">
                Add your first server
              </Link>
              .
            </Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Name</TableHead>
                  <TableHead>WireGuard IP</TableHead>
                  <TableHead>Connection</TableHead>
                  <TableHead>CPU</TableHead>
                  <TableHead>Memory</TableHead>
                  <TableHead>Disk</TableHead>
                  <TableHead>Uptime</TableHead>
                  <TableHead>SIEM</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => {
                  const n = row.node
                  const c = connection(n)
                  return (
                    <TableRow
                      key={n.name}
                      className="cursor-pointer"
                      onClick={() => navigate(`/servers/${enc(n.name)}`)}
                    >
                      <TableCell className="pl-4">
                        <div className="font-medium">{n.name}</div>
                        <div className="text-muted-foreground text-xs capitalize">{n.role}</div>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{n.wgIp}</TableCell>
                      <TableCell>
                        <StatusBadge tone={c.tone}>{c.label}</StatusBadge>
                      </TableCell>
                      <TableCell>
                        <UsageBar value={row.metrics?.cpuPct} />
                      </TableCell>
                      <TableCell>
                        <UsageBar value={row.metrics?.memPct} />
                      </TableCell>
                      <TableCell>
                        <UsageBar value={row.metrics?.diskPct} />
                      </TableCell>
                      <TableCell className="tabular-nums">{uptime(row.metrics?.uptimeSeconds)}</TableCell>
                      <TableCell>
                        {row.siem ? (
                          <StatusBadge tone={row.siem === "active" ? "ok" : "warn"}>{row.siem}</StatusBadge>
                        ) : (
                          <span className="text-muted-foreground">–</span>
                        )}
                      </TableCell>
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${n.name}`}>
                              <MoreHorizontal />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem asChild>
                              <Link to={`/servers/${enc(n.name)}`}>
                                <Server /> Details
                              </Link>
                            </DropdownMenuItem>
                            {n.managed && (
                              <DropdownMenuItem asChild>
                                <Link to={`/firewall?server=${enc(n.name)}`}>
                                  <Flame /> Firewall
                                </Link>
                              </DropdownMenuItem>
                            )}
                            {n.role !== "management" && (
                              <>
                                <DropdownMenuSeparator />
                                <RemoveServer row={row} />
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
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
