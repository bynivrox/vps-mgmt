import { useEffect, useRef, useState, type FormEvent } from "react"
import { Link } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckCircle2, Cloud, Copy, Loader2, Server, XCircle } from "lucide-react"
import { toast } from "sonner"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ErrorAlert, PageHeader, ProductIcon } from "@/components/console"
import { api, enc, type JobInfo, type NewServer, type ProviderChoice, type ProvidersResponse } from "@/lib/api"
import { cn } from "@/lib/utils"

const JOB_POLL_MS = 2000
const NAME_PATTERN = "[a-z0-9][a-z0-9\\-]{0,30}"

type Options = Pick<NewServer, "publicSsh" | "publicWeb" | "crowdsec" | "copyAdminKeys">

const optionLabels: { key: keyof Options; label: string; hint: string }[] = [
  { key: "publicWeb", label: "Public web (80/443)", hint: "Open HTTP and HTTPS to the internet." },
  { key: "publicSsh", label: "Public SSH", hint: "Keep port 22 reachable; off means SSH over WireGuard only." },
  { key: "crowdsec", label: "CrowdSec", hint: "Install the CrowdSec agent and firewall bouncer." },
  { key: "copyAdminKeys", label: "Copy admin SSH keys", hint: "Install the management VPS's authorized keys." },
]

function ChoiceSelect({
  label,
  choices,
  value,
  onChange,
}: {
  label: string
  choices: ProviderChoice[]
  value?: string
  onChange: (v: string) => void
}) {
  return (
    <div className="grid gap-2">
      <Label>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="w-full">
          <SelectValue placeholder={`Choose ${label.toLowerCase()}`} />
        </SelectTrigger>
        <SelectContent>
          {choices.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function JobView({ job, onRetry }: { job: JobInfo; onRetry: () => void }) {
  const logRef = useRef<HTMLPreElement>(null)
  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight })
  }, [job.log])
  const running = job.status === "running"
  const ok = job.status === "succeeded"
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {running ? (
            <Loader2 className="size-4 animate-spin" />
          ) : ok ? (
            <CheckCircle2 className="size-4 text-emerald-500" />
          ) : (
            <XCircle className="text-destructive size-4" />
          )}
          Provisioning {job.target}
          <Badge variant={running ? "secondary" : ok ? "default" : "destructive"}>{job.status}</Badge>
        </CardTitle>
        <CardDescription>
          Job {job.id}, started {new Date(job.startedUnix * 1000).toLocaleTimeString()}. You can leave this page; the
          job keeps running.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <pre
          ref={logRef}
          className="max-h-[28rem] overflow-auto rounded-md bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-100"
        >
          {job.log || "Waiting for output…"}
        </pre>
      </CardContent>
      {!running && (
        <CardFooter className="gap-2">
          {ok ? (
            <Button asChild>
              <Link to={`/servers/${enc(job.target)}`}>Open {job.target}</Link>
            </Button>
          ) : (
            <Button variant="outline" onClick={onRetry}>
              Remove and try again
            </Button>
          )}
          <Button variant="ghost" asChild>
            <Link to="/servers">Back to servers</Link>
          </Button>
        </CardFooter>
      )}
    </Card>
  )
}

export function ServerNewPage() {
  const qc = useQueryClient()
  const providers = useQuery({ queryKey: ["providers"], queryFn: () => api.get<ProvidersResponse>("/providers") })
  const [providerId, setProviderId] = useState<string>()
  const [form, setForm] = useState<NewServer>({
    provider: "manual",
    name: "",
    host: "",
    port: 22,
    publicSsh: true,
    publicWeb: true,
    crowdsec: true,
    copyAdminKeys: true,
    openPorts: "",
  })
  const [auth, setAuth] = useState<"key" | "password">("key")
  const [jobId, setJobId] = useState<string>()

  const list = providers.data?.providers ?? []
  const provider = list.find((p) => p.id === providerId) ?? list.find((p) => p.configured)
  const key = providers.data?.provisioningKey
  const set = <K extends keyof NewServer>(k: K, v: NewServer[K]) => setForm((f) => ({ ...f, [k]: v }))

  const job = useQuery({
    queryKey: ["job", jobId],
    queryFn: () => api.get<JobInfo>(`/jobs/${enc(jobId!)}`),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data?.status === "running" || !q.state.data ? JOB_POLL_MS : false),
  })

  const start = useMutation({
    mutationFn: (body: NewServer) => api.post<JobInfo>("/servers", body),
    onSuccess: (j) => {
      setForm((f) => ({ ...f, rootPassword: "", newtSecret: "" }))
      qc.setQueryData(["job", j.id], j)
      setJobId(j.id)
      qc.invalidateQueries({ queryKey: ["servers"] })
    },
    onError: (e) => toast.error(e.message),
  })

  const retry = useMutation({
    mutationFn: (name: string) => api.del(`/servers/${enc(name)}`),
    onSuccess: (_, name) => {
      setJobId(undefined)
      set("name", name)
    },
    onError: (e) => toast.error(`Remove failed: ${e.message}`),
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!provider) return
    start.mutate({
      ...form,
      provider: provider.id,
      name: form.name.trim(),
      rootPassword: !provider.canCreateServers && auth === "password" ? form.rootPassword : undefined,
    })
  }

  async function copyKey() {
    if (!key?.data) return
    await navigator.clipboard.writeText(key.data)
    toast.info("Provisioning key copied")
  }

  return (
    <>
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link to="/servers">Servers</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>Add server</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <PageHeader
        title="Add server"
        description="Joins a VPS to the WireGuard network, hardens it and starts monitoring, firewall and log shipping."
      />
      <ErrorAlert error={providers.error?.message} />

      {jobId && job.data ? (
        <JobView job={job.data} onRetry={() => retry.mutate(job.data!.target)} />
      ) : (
        <form onSubmit={submit} className="grid gap-6 xl:grid-cols-[1fr_22rem]">
          <div className="grid gap-6">
            <Card>
              <CardHeader>
                <CardTitle>Provider</CardTitle>
                <CardDescription>Where the server comes from.</CardDescription>
              </CardHeader>
              <CardContent>
                {providers.isLoading ? (
                  <Skeleton className="h-20 w-full" />
                ) : (
                  <RadioGroup value={provider?.id} onValueChange={setProviderId} className="grid gap-3 md:grid-cols-2">
                    {list.map((p) => (
                      <Label
                        key={p.id}
                        htmlFor={`provider-${p.id}`}
                        className={cn(
                          "has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-muted/50 flex cursor-pointer items-start gap-3 rounded-lg border p-4 font-normal",
                          !p.configured && "cursor-not-allowed opacity-60",
                        )}
                      >
                        <RadioGroupItem
                          id={`provider-${p.id}`}
                          value={p.id}
                          disabled={!p.configured}
                          className="mt-0.5"
                        />
                        <ProductIcon
                          slug={p.iconSlug}
                          fallback={p.canCreateServers ? Cloud : Server}
                          className="size-6"
                        />
                        <div className="grid gap-1">
                          <span className="font-medium">{p.displayName}</span>
                          <span className="text-muted-foreground text-xs leading-relaxed">{p.description}</span>
                          {!p.configured && <span className="text-muted-foreground text-xs">Not configured</span>}
                        </div>
                      </Label>
                    ))}
                  </RadioGroup>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Server</CardTitle>
                <CardDescription>The name becomes its hostname on the private network.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-2">
                <div className="grid gap-2 md:col-span-2">
                  <Label htmlFor="name">Name</Label>
                  <Input
                    id="name"
                    required
                    pattern={NAME_PATTERN}
                    placeholder="web-1"
                    value={form.name}
                    onChange={(e) => set("name", e.target.value.toLowerCase())}
                  />
                  <p className="text-muted-foreground text-xs">
                    Lowercase letters, digits and dashes, up to 31 characters.
                  </p>
                </div>

                {provider?.canCreateServers ? (
                  <>
                    <ChoiceSelect
                      label="Location"
                      choices={provider.options.locations}
                      value={form.location}
                      onChange={(v) => set("location", v)}
                    />
                    <ChoiceSelect
                      label="Size"
                      choices={provider.options.sizes}
                      value={form.size}
                      onChange={(v) => set("size", v)}
                    />
                    <ChoiceSelect
                      label="Image"
                      choices={provider.options.images}
                      value={form.image}
                      onChange={(v) => set("image", v)}
                    />
                  </>
                ) : (
                  <>
                    <div className="grid gap-2">
                      <Label htmlFor="host">Public IP or hostname</Label>
                      <Input
                        id="host"
                        required
                        placeholder="203.0.113.10"
                        value={form.host}
                        onChange={(e) => set("host", e.target.value.trim())}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="port">SSH port</Label>
                      <Input
                        id="port"
                        type="number"
                        min={1}
                        max={65535}
                        required
                        value={form.port}
                        onChange={(e) => set("port", Number(e.target.value))}
                      />
                    </div>
                    <div className="grid gap-3 md:col-span-2">
                      <Label>First login</Label>
                      <RadioGroup
                        value={auth}
                        onValueChange={(v) => setAuth(v as "key" | "password")}
                        className="flex gap-6"
                      >
                        <div className="flex items-center gap-2">
                          <RadioGroupItem id="auth-key" value="key" />
                          <Label htmlFor="auth-key" className="font-normal">
                            Provisioning key (recommended)
                          </Label>
                        </div>
                        <div className="flex items-center gap-2">
                          <RadioGroupItem id="auth-password" value="password" />
                          <Label htmlFor="auth-password" className="font-normal">
                            Root password
                          </Label>
                        </div>
                      </RadioGroup>
                      {auth === "password" && (
                        <Input
                          type="password"
                          autoComplete="off"
                          required
                          placeholder="Used once for the first login, never stored"
                          value={form.rootPassword ?? ""}
                          onChange={(e) => set("rootPassword", e.target.value)}
                        />
                      )}
                    </div>
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Options</CardTitle>
                <CardDescription>
                  Firewall and security defaults. You can change ports later on the Firewall page.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4">
                {optionLabels.map((o) => (
                  <div key={o.key} className="flex items-center justify-between gap-4">
                    <div className="grid gap-0.5">
                      <Label htmlFor={o.key}>{o.label}</Label>
                      <span className="text-muted-foreground text-xs">{o.hint}</span>
                    </div>
                    <Switch id={o.key} checked={form[o.key]} onCheckedChange={(v) => set(o.key, v)} />
                  </div>
                ))}
                <Separator />
                <div className="grid gap-2">
                  <Label htmlFor="open-ports">Extra open ports</Label>
                  <Input
                    id="open-ports"
                    placeholder="25565 51820/udp"
                    pattern="[0-9a-z/ ,]*"
                    value={form.openPorts}
                    onChange={(e) => set("openPorts", e.target.value)}
                  />
                  <p className="text-muted-foreground text-xs">Space separated; add /udp for UDP.</p>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="grid gap-2">
                    <Label htmlFor="newt-id">Pangolin Newt ID (optional)</Label>
                    <Input
                      id="newt-id"
                      autoComplete="off"
                      value={form.newtId ?? ""}
                      onChange={(e) => set("newtId", e.target.value)}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="newt-secret">Newt secret</Label>
                    <Input
                      id="newt-secret"
                      type="password"
                      autoComplete="off"
                      required={!!form.newtId}
                      value={form.newtSecret ?? ""}
                      onChange={(e) => set("newtSecret", e.target.value)}
                    />
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="grid content-start gap-6">
            <Card>
              <CardHeader>
                <CardTitle>Provisioning key</CardTitle>
                <CardDescription>
                  {provider?.canCreateServers
                    ? "Installed as the new server's root key automatically."
                    : "Add this as root's SSH key at your provider (or in ~/.ssh/authorized_keys) before you start."}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                {key?.error ? (
                  <ErrorAlert title="Host agent unavailable" error={key.error} />
                ) : (
                  <>
                    <code className="bg-muted block max-h-32 overflow-auto rounded-md p-3 font-mono text-xs break-all">
                      {key?.data ?? "Loading…"}
                    </code>
                    <Button type="button" variant="outline" size="sm" onClick={copyKey} disabled={!key?.data}>
                      <Copy /> Copy key
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>
            <Button type="submit" size="lg" disabled={!provider || start.isPending || !key?.data}>
              {start.isPending && <Loader2 className="animate-spin" />} Start provisioning
            </Button>
          </div>
        </form>
      )}
    </>
  )
}
