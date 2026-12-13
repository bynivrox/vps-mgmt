import { useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { api, type DnsAssistantReport, type DnsRecord, type Section } from "@/lib/api"

// Dokploy and Pangolin don't notify NCC, so the assistant looks again every minute
const RECHECK_MS = 60_000

export function useDnsAssistant() {
  return useQuery({
    queryKey: ["dns-assistant"],
    queryFn: () => api.get<Section<DnsAssistantReport>>("/dns/assistant"),
    refetchInterval: RECHECK_MS,
  })
}

/** Creates the record for one host; the server decides the value (the management VPS). */
export function useDnsFix() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (host: string) => api.post<DnsRecord[]>("/dns/assistant/fix", { host }),
    onSuccess: (records, host) => {
      toast.success(`DNS for ${host} created`, {
        description: records.map((r) => `${r.type} → ${r.content}`).join(", "),
      })
      qc.invalidateQueries({ queryKey: ["dns-assistant"] })
      qc.invalidateQueries({ queryKey: ["dns-records"] })
    },
    onError: (e, host) => toast.error(`Couldn't create DNS for ${host}`, { description: e.message }),
  })
}

export const missingHosts = (report: DnsAssistantReport | null | undefined) =>
  (report?.domains ?? []).filter((d) => d.status === "Missing").map((d) => d.host)

export type DnsFixes = ReturnType<typeof useDnsFixes>

/** Fix one host or all of them, one after another; tracks which host is being fixed. */
export function useDnsFixes() {
  const fix = useDnsFix()
  const [fixingAll, setFixingAll] = useState(false)
  const fixAll = async (hosts: string[]) => {
    setFixingAll(true)
    for (const host of hosts) await fix.mutateAsync(host).catch(() => undefined)
    setFixingAll(false)
  }
  return {
    fix: (host: string) => fix.mutate(host),
    fixAll,
    fixingAll,
    busy: fix.isPending || fixingAll,
    isFixing: (host: string) => (fix.isPending && fix.variables === host) || fixingAll,
  }
}
