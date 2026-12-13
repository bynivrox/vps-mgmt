import { useState } from "react"
import { useDnsAssistant } from "@/hooks/use-dns-assistant"
import { MOBILE_BREAKPOINT } from "@/hooks/use-mobile"

const OPEN_KEY = "ncc.assistant.open"
// phones get the assistant as a sheet, which shouldn't pop open on every page load

/** Open/closed state of the assistant panel, remembered across visits (open by default on desktop). */
export function useAssistantOpen() {
  const [open, setOpen] = useState(
    () => window.innerWidth >= MOBILE_BREAKPOINT && localStorage.getItem(OPEN_KEY) !== "false",
  )
  const set = (next: boolean) => {
    localStorage.setItem(OPEN_KEY, String(next))
    setOpen(next)
  }
  return [open, set] as const
}

/** How many things need attention (shown as a badge on the toggle). */
export function useAssistantCount() {
  const report = useDnsAssistant().data?.data
  return report?.domains.filter((d) => d.status === "Missing" || d.status === "Elsewhere").length ?? 0
}
