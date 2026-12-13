import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { ArrowRight, CheckCircle2, Globe, Loader2, Plug, Sparkles, Wand2, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorAlert, ProductIcon } from "@/components/console"
import { DomainAction, UsedBy } from "@/components/dns-assistant"
import { useDnsAssistant, useDnsFixes, type DnsFixes } from "@/hooks/use-dns-assistant"
import { useAssistantCount } from "@/hooks/use-assistant"
import { useIsMobile } from "@/hooks/use-mobile"
import type { DomainCheck } from "@/lib/api"
import { cn } from "@/lib/utils"

function Item({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactNode
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="bg-card space-y-2 rounded-md border p-3">
      <div className="flex items-start gap-2">
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-sm leading-snug font-medium">{title}</div>
          {children}
        </div>
      </div>
      {action && <div className="flex justify-end">{action}</div>}
    </div>
  )
}

function DnsItem({ domain, fixes }: { domain: DomainCheck; fixes: DnsFixes }) {
  const missing = domain.status === "Missing"
  return (
    <Item
      icon={<Globe className={cn("size-4", missing ? "text-destructive" : "text-amber-500")} />}
      title={
        <>
          <span className="font-mono break-all">{domain.host}</span>{" "}
          <span className="text-muted-foreground font-normal">
            {missing ? "has no DNS record" : "points somewhere else"}
          </span>
        </>
      }
      action={<DomainAction domain={domain} fixes={fixes} />}
    >
      <UsedBy domain={domain} />
      {!missing && domain.records.length > 0 && (
        <p className="text-muted-foreground text-xs">
          Now: <span className="font-mono">{domain.records.map((r) => `${r.type} ${r.content}`).join(", ")}</span>
        </p>
      )}
    </Item>
  )
}

/** The panel's contents: everything NCC suggests you do, each with its fix. */
function AssistantBody() {
  const q = useDnsAssistant()
  const fixes = useDnsFixes()
  const report = q.data?.data
  const missing = report?.domains.filter((d) => d.status === "Missing") ?? []
  const elsewhere = report?.domains.filter((d) => d.status === "Elsewhere") ?? []

  if (q.isLoading) return <Skeleton className="h-24 w-full" />
  if (q.error) return <ErrorAlert title="Assistant unavailable" error={q.error.message} />
  if (q.data?.error) return <ErrorAlert title="DNS check failed" error={q.data.error} />

  const nothing = report?.dnsConfigured && missing.length + elsewhere.length === 0 && report.errors.length === 0
  return (
    <div className="space-y-3">
      {report?.errors.map((e) => (
        <ErrorAlert key={e} title="Couldn't read domains" error={e} />
      ))}

      {report && !report.dnsConfigured && report.domains.length > 0 && (
        <Item
          icon={<Plug className="text-primary size-4" />}
          title={`Connect Cloudflare to check ${report.domains.length} domain${report.domains.length === 1 ? "" : "s"}`}
          action={
            <Button size="sm" variant="outline" asChild>
              <Link to="/integrations">
                Integrations <ArrowRight />
              </Link>
            </Button>
          }
        >
          <p className="text-muted-foreground text-xs">
            Add a token with <code className="font-mono">install-nivrox.sh --configure</code>.
          </p>
        </Item>
      )}

      {missing.length > 1 && (
        <Button className="w-full" onClick={() => fixes.fixAll(missing.map((d) => d.host))} disabled={fixes.busy}>
          {fixes.fixingAll ? <Loader2 className="animate-spin" /> : <Wand2 />} Create all {missing.length} DNS records
        </Button>
      )}
      {missing.map((d) => (
        <DnsItem key={d.host} domain={d} fixes={fixes} />
      ))}
      {elsewhere.map((d) => (
        <DnsItem key={d.host} domain={d} fixes={fixes} />
      ))}

      {nothing && (
        <div className="text-muted-foreground flex flex-col items-center gap-2 py-8 text-center text-sm">
          <CheckCircle2 className="size-8 text-emerald-500" />
          All good. Nothing needs your attention.
        </div>
      )}

      {report?.dnsConfigured && report.target && missing.length > 0 && (
        <p className="text-muted-foreground flex items-start gap-1.5 text-xs">
          <ProductIcon slug="cloudflare" fallback={Globe} className="mt-px size-3.5 shrink-0" />
          <span>
            New records point to the management VPS (
            <span className="font-mono">{[report.target.ipv4, report.target.ipv6].filter(Boolean).join(", ")}</span>),
            DNS only.
          </span>
        </p>
      )}
    </div>
  )
}

function Heading({ onClose }: { onClose: () => void }) {
  const count = useAssistantCount()
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
      <Sparkles className="text-primary size-4" />
      <span className="text-sm font-semibold">Assistant</span>
      {count > 0 && <Badge>{count}</Badge>}
      <Button variant="ghost" size="icon-sm" className="ml-auto" onClick={onClose} aria-label="Close assistant">
        <X />
      </Button>
    </div>
  )
}

/** Right-hand assistant: a fixed panel on desktop, a sheet on phones. */
export function AssistantPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const isMobile = useIsMobile()

  if (isMobile)
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="w-[22rem] gap-0 p-0 [&>button]:hidden">
          <SheetTitle className="sr-only">Assistant</SheetTitle>
          <SheetDescription className="sr-only">Things that need your attention</SheetDescription>
          <Heading onClose={() => onOpenChange(false)} />
          <ScrollArea className="min-h-0 flex-1">
            <div className="p-4">
              <AssistantBody />
            </div>
          </ScrollArea>
        </SheetContent>
      </Sheet>
    )

  if (!open) return null
  return (
    <aside className="bg-sidebar sticky top-0 flex h-svh w-80 shrink-0 flex-col border-l">
      <Heading onClose={() => onOpenChange(false)} />
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4">
          <AssistantBody />
        </div>
      </ScrollArea>
    </aside>
  )
}
