import { useQuery } from "@tanstack/react-query"
import { Plug, RefreshCw, Server } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ErrorAlert, PageHeader, ProductIcon, StatusBadge, type Tone } from "@/components/console"
import { api, type IntegrationState, type IntegrationsResponse } from "@/lib/api"

const state: Record<IntegrationState, { tone: Tone; label: string }> = {
  Ok: { tone: "ok", label: "Connected" },
  Error: { tone: "bad", label: "Error" },
  NotConfigured: { tone: "muted", label: "Not configured" },
}

export function IntegrationsPage() {
  const q = useQuery({ queryKey: ["integrations"], queryFn: () => api.get<IntegrationsResponse>("/integrations") })
  const d = q.data

  return (
    <>
      <PageHeader
        title="Integrations"
        description={
          <>
            Backends NCC talks to. Settings live in <code className="font-mono">/opt/nivrox/.env</code>; change them
            with <code className="font-mono">install-nivrox.sh --configure</code>.
          </>
        }
        actions={
          <Button variant="outline" size="sm" onClick={() => q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={q.isFetching ? "animate-spin" : ""} /> Check again
          </Button>
        }
      />
      <ErrorAlert error={q.error?.message} />

      <Card className="py-0">
        <CardContent className="px-0">
          {q.isLoading ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Integration</TableHead>
                  <TableHead>Used for</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Detail</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {d?.integrations.map((i) => (
                  <TableRow key={i.name}>
                    <TableCell className="pl-4">
                      <div className="flex items-center gap-3 font-medium">
                        <ProductIcon slug={i.iconSlug} fallback={i.name === "Host agent" ? Server : Plug} />
                        {i.name}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{i.category}</TableCell>
                    <TableCell>
                      <StatusBadge tone={state[i.state].tone}>{state[i.state].label}</StatusBadge>
                    </TableCell>
                    <TableCell className="text-muted-foreground max-w-md text-sm whitespace-normal">
                      {i.detail ?? ""}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Management VPS status</CardTitle>
          <CardDescription>
            Output of <code className="font-mono">mgmt status</code>, through the host agent.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {d?.agentStatus.error ? (
            <ErrorAlert title="Host agent unavailable" error={d.agentStatus.error} />
          ) : (
            <pre className="bg-muted max-h-[28rem] overflow-auto rounded-md p-3 font-mono text-xs">
              {d?.agentStatus.data ?? "…"}
            </pre>
          )}
        </CardContent>
      </Card>
    </>
  )
}
