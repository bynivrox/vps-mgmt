import { useState, type FormEvent } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, Cloud, CloudOff, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { api, enc, type DnsRecord, type DnsRecordBody, type DnsZone } from "@/lib/api"
import {
  AUTO_TTL,
  CLOUDFLARE_ORANGE,
  DEFAULT_MX_PRIORITY,
  PROXIABLE,
  TTLS,
  TYPES,
  contentHint,
  emptyRecord,
  relative,
} from "@/lib/dns"

export function InUseWarning({ name }: { name: string }) {
  return (
    <Alert>
      <AlertTriangle />
      <AlertTitle>{name} is used by this stack</AlertTitle>
      <AlertDescription>
        Pangolin, Dokploy, Grafana or this console are reached through it. A wrong value can lock you out of the
        console.
      </AlertDescription>
    </Alert>
  )
}

export function RecordDialog({
  zone,
  record,
  inUse,
  open,
  onOpenChange,
}: {
  zone: DnsZone
  record: DnsRecord | null
  inUse: string[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const qc = useQueryClient()
  const [form, setForm] = useState<DnsRecordBody>(() =>
    record
      ? {
          type: record.type,
          name: relative(record.name, zone.name),
          content: record.content,
          ttl: record.ttl,
          proxied: record.proxied ?? false,
          priority: record.priority,
          comment: record.comment,
        }
      : emptyRecord(),
  )
  const set = <K extends keyof DnsRecordBody>(k: K, v: DnsRecordBody[K]) => setForm((f) => ({ ...f, [k]: v }))
  const fullName = form.name.trim() === "" || form.name.trim() === "@" ? zone.name : `${form.name.trim()}.${zone.name}`
  const proxiable = PROXIABLE.includes(form.type)

  const save = useMutation({
    mutationFn: () => {
      const body = { ...form, proxied: proxiable && form.proxied }
      const base = `/dns/zones/${enc(zone.id)}/records`
      return record ? api.put<DnsRecord>(`${base}/${enc(record.id)}`, body) : api.post<DnsRecord>(base, body)
    },
    onSuccess: (r) => {
      toast.success(`${record ? "Updated" : "Created"} ${r.type} ${r.name}`)
      qc.invalidateQueries({ queryKey: ["dns-records", zone.id] })
      onOpenChange(false)
    },
    onError: (e) => toast.error(e.message),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    save.mutate()
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{record ? "Edit record" : "Add record"}</DialogTitle>
            <DialogDescription>
              In zone <span className="font-mono">{zone.name}</span>. Changes go live at Cloudflare right away.
            </DialogDescription>
          </DialogHeader>

          {inUse.includes(fullName.toLowerCase()) && <InUseWarning name={fullName} />}

          <div className="grid grid-cols-[7rem_1fr] gap-3">
            <div className="grid gap-2">
              <Label>Type</Label>
              <Select
                value={form.type}
                disabled={!!record}
                onValueChange={(v) =>
                  setForm((f) => ({ ...f, type: v, priority: v === "MX" ? (f.priority ?? DEFAULT_MX_PRIORITY) : null }))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="dns-name">Name</Label>
              <div className="flex items-center">
                <Input
                  id="dns-name"
                  placeholder="@ or www"
                  value={form.name}
                  onChange={(e) => set("name", e.target.value)}
                  className="rounded-r-none"
                />
                <span className="text-muted-foreground bg-muted flex h-8 items-center rounded-r-md border border-l-0 px-2 font-mono text-xs">
                  .{zone.name}
                </span>
              </div>
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="dns-content">{contentHint[form.type]?.label ?? "Content"}</Label>
            {form.type === "TXT" ? (
              <Textarea
                id="dns-content"
                required
                rows={3}
                className="font-mono text-xs"
                placeholder={contentHint.TXT.placeholder}
                value={form.content}
                onChange={(e) => set("content", e.target.value)}
              />
            ) : (
              <Input
                id="dns-content"
                required
                className="font-mono"
                placeholder={contentHint[form.type]?.placeholder}
                value={form.content}
                onChange={(e) => set("content", e.target.value.trim())}
              />
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-2">
              <Label>TTL</Label>
              <Select
                value={String(form.ttl)}
                onValueChange={(v) => set("ttl", Number(v))}
                disabled={proxiable && form.proxied}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TTLS.map((t) => (
                    <SelectItem key={t.value} value={String(t.value)}>
                      {t.label}
                    </SelectItem>
                  ))}
                  {!TTLS.some((t) => t.value === form.ttl) && (
                    <SelectItem value={String(form.ttl)}>{form.ttl} s</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
            {form.type === "MX" && (
              <div className="grid gap-2">
                <Label htmlFor="dns-priority">Priority</Label>
                <Input
                  id="dns-priority"
                  type="number"
                  min={0}
                  max={65535}
                  required
                  value={form.priority ?? ""}
                  onChange={(e) => set("priority", e.target.value === "" ? null : Number(e.target.value))}
                />
              </div>
            )}
          </div>

          {proxiable && (
            <div className="flex items-center justify-between gap-4 rounded-md border p-3">
              <div className="grid gap-0.5">
                <Label htmlFor="dns-proxied" className="flex items-center gap-1.5">
                  {form.proxied ? <Cloud className={`size-4 ${CLOUDFLARE_ORANGE}`} /> : <CloudOff className="size-4" />}
                  {form.proxied ? "Proxied" : "DNS only"}
                </Label>
                <span className="text-muted-foreground text-xs">
                  Proxied traffic goes through Cloudflare (hides the server IP, TTL is automatic). Turn it off for SSH,
                  WireGuard and other non-HTTP services.
                </span>
              </div>
              <Switch
                id="dns-proxied"
                checked={form.proxied}
                onCheckedChange={(v) => setForm((f) => ({ ...f, proxied: v, ttl: v ? AUTO_TTL : f.ttl }))}
              />
            </div>
          )}

          <div className="grid gap-2">
            <Label htmlFor="dns-comment">Comment (optional)</Label>
            <Input
              id="dns-comment"
              maxLength={100}
              value={form.comment ?? ""}
              onChange={(e) => set("comment", e.target.value || null)}
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="animate-spin" />} {record ? "Save" : "Add record"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DeleteDialog({
  zone,
  record,
  inUse,
  onClose,
}: {
  zone: DnsZone
  record: DnsRecord | null
  inUse: string[]
  onClose: () => void
}) {
  const qc = useQueryClient()
  const remove = useMutation({
    mutationFn: (r: DnsRecord) => api.del(`/dns/zones/${enc(zone.id)}/records/${enc(r.id)}`),
    onSuccess: (_, r) => {
      toast.success(`Deleted ${r.type} ${r.name}`)
      qc.invalidateQueries({ queryKey: ["dns-records", zone.id] })
    },
    onError: (e) => toast.error(`Delete failed: ${e.message}`),
  })
  return (
    <AlertDialog open={!!record} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Delete {record?.type} {record?.name}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            It points to <span className="font-mono break-all">{record?.content}</span>. Resolvers may keep the old
            answer until its TTL runs out.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {record && inUse.includes(record.name.toLowerCase()) && <InUseWarning name={record.name} />}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => record && remove.mutate(record)}>
            Delete record
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
