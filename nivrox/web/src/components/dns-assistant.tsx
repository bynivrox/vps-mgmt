import { useState } from "react"
import { Link } from "react-router-dom"
import { ArrowRight, Boxes, CheckCircle2, Loader2, Network, Sparkles, Wand2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ErrorAlert, ProductIcon, StatusBadge, type Tone } from "@/components/console"
import { missingHosts, useDnsAssistant, useDnsFix } from "@/hooks/use-dns-assistant"
import type { DomainCheck, DomainDnsStatus } from "@/lib/api"
import { enc } from "@/lib/api"

const status: Record<DomainDnsStatus, { tone: Tone; label: string; hint: string }> = {
  Missing: { tone: "bad", label: "No DNS record", hint: "Nobody can reach this domain yet." },
  Elsewhere: { tone: "warn", label: "Points elsewhere", hint: "Its record doesn't point to the management VPS." },
  Ok: { tone: "ok", label: "OK", hint: "Points to the management VPS." },
  Wildcard: { tone: "ok", label: "Wildcard", hint: "Covered by a wildcard record." },
  NoZone: {
    tone: "muted",
    label: "Not in Cloudflare",
    hint: "Its zone isn't in your Cloudflare account; set DNS there.",
  },
}

function summary(dnsConfigured: boolean, missing: number) {
  if (!dnsConfigured) return "Connect Cloudflare to check the domains you set up in Dokploy and Pangolin."
  if (missing === 0) return "Every domain from Dokploy and Pangolin is checked against your Cloudflare zones."
  if (missing === 1) return "A domain from Dokploy or Pangolin has no DNS record yet."
  return `${missing} domains from Dokploy or Pangolin have no DNS record yet.`
}

const actionable = (d: DomainCheck) => d.status === "Missing" || d.status === "Elsewhere"

function UsedBy({ domain }: { domain: DomainCheck }) {
  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {domain.usedBy.map((u) => (
        <span key={`${u.source}-${u.owner}`} className="flex items-center gap-1">
          <ProductIcon
            slug={u.source.toLowerCase()}
            fallback={u.source === "Dokploy" ? Boxes : Network}
            className="size-3.5"
          />
          {u.source} · {u.owner}
        </span>
      ))}
    </div>
  )
}

function DomainRow({ domain, fixing, onFix }: { domain: DomainCheck; fixing: boolean; onFix: () => void }) {
  const s = status[domain.status]
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-2.5">
      <div className="min-w-0 space-y-1">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm">{domain.host}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <StatusBadge tone={s.tone}>{s.label}</StatusBadge>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {s.hint}
              {domain.records.length > 0 && ` Now: ${domain.records.map((r) => `${r.type} ${r.content}`).join(", ")}`}
            </TooltipContent>
          </Tooltip>
        </div>
        <UsedBy domain={domain} />
      </div>
      {domain.status === "Missing" && (
        <Button size="sm" onClick={onFix} disabled={fixing}>
          {fixing ? <Loader2 className="animate-spin" /> : <Wand2 />} Create record
        </Button>
      )}
      {domain.status === "Elsewhere" && domain.zoneId && (
        <Button size="sm" variant="outline" asChild>
          <Link to={`/dns?zone=${enc(domain.zoneId)}&q=${enc(domain.host)}`}>
            Review <ArrowRight />
          </Link>
        </Button>
      )}
    </li>
  )
}

/**
 * Tells you when a domain set up in Dokploy or Pangolin has no DNS record, and creates it in one click.
 * "compact" (Overview) shows only domains that need attention and hides itself when there are none.
 */
export function DnsAssistant({ compact = false }: { compact?: boolean }) {
  const q = useDnsAssistant()
  const fix = useDnsFix()
  const [fixingAll, setFixingAll] = useState(false)
  const report = q.data?.data
  const missing = missingHosts(report)
  const domains = (report?.domains ?? []).filter((d) => !compact || actionable(d))

  if (compact && (!report?.dnsConfigured || domains.length === 0)) return null
  if (!q.data) return null
  if (!q.data.configured || q.data.error)
    return <ErrorAlert title="DNS assistant unavailable" error={q.data.error ?? "Not configured"} />

  const fixAll = async () => {
    setFixingAll(true)
    for (const host of missing) await fix.mutateAsync(host).catch(() => undefined)
    setFixingAll(false)
  }
  const target = report?.target
  const busy = fix.isPending || fixingAll

  return (
    <Card className={missing.length > 0 ? "border-primary/40" : undefined}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="text-primary size-4" /> DNS assistant
          {missing.length > 0 && <Badge>{missing.length} missing</Badge>}
        </CardTitle>
        <CardDescription>{summary(!!report?.dnsConfigured, missing.length)}</CardDescription>
        {missing.length > 1 && (
          <CardAction>
            <Button size="sm" onClick={fixAll} disabled={busy}>
              {fixingAll ? <Loader2 className="animate-spin" /> : <Wand2 />} Create all ({missing.length})
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {report?.errors.map((e) => (
          <ErrorAlert key={e} title="Couldn't read domains" error={e} />
        ))}
        {domains.length === 0 ? (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <CheckCircle2 className="size-4 text-emerald-500" /> No domains found in Dokploy or Pangolin yet.
          </p>
        ) : (
          <ul className="divide-y">
            {domains.map((d) => (
              <DomainRow
                key={d.host}
                domain={d}
                fixing={busy && (fix.variables === d.host || fixingAll)}
                onFix={() => fix.mutate(d.host)}
              />
            ))}
          </ul>
        )}
      </CardContent>
      {report?.dnsConfigured && (
        <CardFooter className="text-muted-foreground text-xs">
          {target ? (
            <>
              New records point to the management VPS:{" "}
              <span className="text-foreground mx-1 font-mono">
                {[target.ipv4, target.ipv6].filter(Boolean).join(", ")}
              </span>
              ({target.source}), DNS only.
            </>
          ) : (
            <>
              Target IP unknown: set DNS_TARGET_IPV4 in /opt/nivrox/.env (install-nivrox.sh sets it from the public IP).
            </>
          )}
        </CardFooter>
      )}
    </Card>
  )
}
