import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { CheckCircle2, History, RefreshCw, Search, XCircle } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Empty, ErrorAlert, PageHeader } from "@/components/console"
import { api, type AuditEntry } from "@/lib/api"

export function AuditPage() {
  const q = useQuery({ queryKey: ["audit"], queryFn: () => api.get<AuditEntry[]>("/audit") })
  const [search, setSearch] = useState("")
  const s = search.toLowerCase()
  const rows = (q.data ?? []).filter(
    (e) => !s || [e.user, e.action, e.target, e.detail ?? ""].some((v) => v.toLowerCase().includes(s)),
  )

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every change made from the console, newest first."
        actions={
          <>
            <div className="relative w-56">
              <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
              <Input
                placeholder="Filter…"
                className="pl-8"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Button variant="outline" size="sm" onClick={() => q.refetch()} disabled={q.isFetching}>
              <RefreshCw className={q.isFetching ? "animate-spin" : ""} /> Refresh
            </Button>
          </>
        }
      />
      <ErrorAlert error={q.error?.message} />
      <Card className="py-0">
        <CardContent className="px-0">
          {q.isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : rows.length === 0 ? (
            <Empty icon={History}>{search ? "No matches." : "No changes recorded yet."}</Empty>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Time</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Target</TableHead>
                  <TableHead>Result</TableHead>
                  <TableHead>Detail</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((e, i) => (
                  <TableRow key={i}>
                    <TableCell className="text-muted-foreground pl-4 text-xs whitespace-nowrap">
                      {new Date(e.time).toLocaleString()}
                    </TableCell>
                    <TableCell>{e.user}</TableCell>
                    <TableCell>
                      <Badge variant="secondary" className="font-mono">
                        {e.action}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{e.target}</TableCell>
                    <TableCell>
                      {e.ok ? (
                        <span className="flex items-center gap-1 text-sm text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="size-4" /> OK
                        </span>
                      ) : (
                        <span className="text-destructive flex items-center gap-1 text-sm">
                          <XCircle className="size-4" /> Failed
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground max-w-md text-xs whitespace-normal">
                      {e.detail}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  )
}
