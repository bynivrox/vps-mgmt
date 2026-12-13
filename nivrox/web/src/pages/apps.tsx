import { Fragment } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Boxes, ExternalLink, Globe, Loader2, Lock, LockOpen, Network, RefreshCw, Rocket } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Empty, ErrorAlert, PageHeader, ProductIcon, SectionView, StatusBadge, type Tone } from "@/components/console"
import { api, type AppInfo, type AppsResponse } from "@/lib/api"

const statusTone = (s: string): Tone =>
  s === "done" || s === "running" ? "ok" : s === "error" ? "bad" : s === "idle" ? "muted" : "warn"

function OpenLink({ href, label }: { href: string | null; label: string }) {
  if (!href) return null
  return (
    <Button variant="outline" size="sm" asChild>
      <a href={href} target="_blank" rel="noreferrer noopener">
        {label} <ExternalLink />
      </a>
    </Button>
  )
}

function DeployButton({ app }: { app: AppInfo }) {
  const deploy = useMutation({
    mutationFn: () => api.post("/apps/deploy", { id: app.id, kind: app.kind }),
    onSuccess: () => toast.success(`Deploy of ${app.name} started`),
    onError: (e) => toast.error(`Deploy failed: ${e.message}`),
  })
  return (
    <Button variant="outline" size="sm" onClick={() => deploy.mutate()} disabled={deploy.isPending}>
      {deploy.isPending ? <Loader2 className="animate-spin" /> : <Rocket />} Deploy
    </Button>
  )
}

function groupByProject(apps: AppInfo[]) {
  const groups = new Map<string, AppInfo[]>()
  for (const a of apps) {
    const key = a.project ?? "–"
    groups.set(key, [...(groups.get(key) ?? []), a])
  }
  return [...groups.entries()]
}

export function AppsPage() {
  const q = useQuery({ queryKey: ["apps"], queryFn: () => api.get<AppsResponse>("/apps") })
  const d = q.data

  return (
    <>
      <PageHeader
        title="Apps & access"
        description="Apps deployed with Dokploy, and how people reach them through Pangolin."
        actions={
          <Button variant="outline" size="sm" onClick={() => q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={q.isFetching ? "animate-spin" : ""} /> Refresh
          </Button>
        }
      />
      <ErrorAlert error={q.error?.message} />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ProductIcon slug="dokploy" fallback={Boxes} /> Apps
          </CardTitle>
          <CardDescription>Applications and compose stacks, grouped by project.</CardDescription>
          <CardAction>
            <OpenLink href={d?.dokployUrl ?? null} label="Open Dokploy" />
          </CardAction>
        </CardHeader>
        <CardContent>
          <SectionView section={d?.apps} what="app platform">
            {(apps) =>
              apps.length === 0 ? (
                <Empty icon={Boxes}>No apps deployed yet.</Empty>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="w-28" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {groupByProject(apps).map(([project, items]) => (
                      <Fragment key={project}>
                        <TableRow className="bg-muted/40 hover:bg-muted/40">
                          <TableCell colSpan={4} className="text-muted-foreground py-1.5 text-xs font-medium">
                            {project}
                          </TableCell>
                        </TableRow>
                        {items.map((a) => (
                          <TableRow key={`${a.kind}-${a.id}`}>
                            <TableCell className="font-medium">{a.name}</TableCell>
                            <TableCell>
                              <Badge variant="secondary">{a.kind}</Badge>
                            </TableCell>
                            <TableCell>
                              <StatusBadge tone={statusTone(a.status)}>{a.status}</StatusBadge>
                            </TableCell>
                            <TableCell className="text-right">
                              <DeployButton app={a} />
                            </TableCell>
                          </TableRow>
                        ))}
                      </Fragment>
                    ))}
                  </TableBody>
                </Table>
              )
            }
          </SectionView>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ProductIcon slug="pangolin" fallback={Network} /> Sites
            </CardTitle>
            <CardDescription>Servers connected to Pangolin through Newt.</CardDescription>
            <CardAction>
              <OpenLink href={d?.pangolinUrl ?? null} label="Open Pangolin" />
            </CardAction>
          </CardHeader>
          <CardContent>
            <SectionView section={d?.sites} what="access gateway">
              {(sites) =>
                sites.length === 0 ? (
                  <Empty icon={Network}>No sites.</Empty>
                ) : (
                  <ul className="divide-y text-sm">
                    {sites.map((s) => (
                      <li key={s.id} className="flex items-center justify-between py-2">
                        <span className="font-medium">{s.name}</span>
                        <span className="flex items-center gap-2">
                          <span className="text-muted-foreground text-xs">{s.type}</span>
                          <StatusBadge tone={s.online ? "ok" : "bad"}>{s.online ? "online" : "offline"}</StatusBadge>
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
            <CardTitle className="flex items-center gap-2">
              <Globe className="text-muted-foreground size-5" /> Resources
            </CardTitle>
            <CardDescription>Public addresses and whether Pangolin SSO protects them.</CardDescription>
          </CardHeader>
          <CardContent>
            <SectionView section={d?.resources} what="access gateway">
              {(resources) =>
                resources.length === 0 ? (
                  <Empty icon={Globe}>No resources.</Empty>
                ) : (
                  <ul className="divide-y text-sm">
                    {resources.map((r) => (
                      <li key={r.id} className="flex items-center justify-between gap-3 py-2">
                        <div className="min-w-0">
                          <div className="font-medium">{r.name}</div>
                          {r.domain && (
                            <a
                              href={`https://${r.domain}`}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="text-muted-foreground truncate text-xs hover:underline"
                            >
                              {r.domain}
                            </a>
                          )}
                        </div>
                        {r.authRequired == null ? null : r.authRequired ? (
                          <Badge variant="secondary">
                            <Lock /> SSO
                          </Badge>
                        ) : (
                          <Badge variant="outline">
                            <LockOpen /> Public
                          </Badge>
                        )}
                      </li>
                    ))}
                  </ul>
                )
              }
            </SectionView>
          </CardContent>
        </Card>
      </div>
    </>
  )
}
