import { useEffect } from "react"
import { toast } from "sonner"
import { useDnsAssistant, useDnsFix } from "@/hooks/use-dns-assistant"

const SEEN_KEY = "ncc.dns-assistant.seen"
const TOAST_MS = 20_000

function seen(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? "[]") as string[])
  } catch {
    return new Set()
  }
}

/**
 * Raises a toast, once per browser session, for every domain that appears without a DNS record.
 * While the assistant panel is open it shows them already: they are only marked as seen then.
 */
export function useDnsAlerts(quiet: boolean) {
  const q = useDnsAssistant()
  const fix = useDnsFix()
  const report = q.data?.data
  const { mutate } = fix

  useEffect(() => {
    if (!report?.dnsConfigured) return
    const known = seen()
    const fresh = report.domains.filter((d) => d.status === "Missing" && !known.has(d.host))
    for (const d of fresh) {
      known.add(d.host)
      if (quiet) continue
      const by = d.usedBy.map((u) => `${u.source} · ${u.owner}`).join(", ")
      toast.warning(`${d.host} has no DNS record`, {
        description: `Set up in ${by}. Nobody can reach it until it has one.`,
        duration: TOAST_MS,
        action: { label: "Create record", onClick: () => mutate(d.host) },
      })
    }
    sessionStorage.setItem(SEEN_KEY, JSON.stringify([...known]))
  }, [report, mutate, quiet])

  return report?.domains.filter((d) => d.status === "Missing").length ?? 0
}
