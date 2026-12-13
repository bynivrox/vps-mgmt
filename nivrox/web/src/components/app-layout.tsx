import { Suspense } from "react"
import { Link, NavLink, Outlet, useLocation } from "react-router-dom"
import { useTheme } from "next-themes"
import {
  Boxes,
  ChevronsUpDown,
  Flame,
  Globe,
  History,
  LayoutDashboard,
  LogOut,
  Monitor,
  Moon,
  Plug,
  Server,
  ShieldCheck,
  Sparkles,
  Sun,
} from "lucide-react"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import { AssistantPanel } from "@/components/assistant-panel"
import { useAssistantCount, useAssistantOpen } from "@/hooks/use-assistant"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useDnsAlerts } from "@/hooks/use-dns-alerts"
import { useMe } from "@/hooks/use-me"

const main = [
  { to: "/", label: "Overview", icon: LayoutDashboard, end: true },
  { to: "/servers", label: "Servers", icon: Server },
  { to: "/apps", label: "Apps & access", icon: Boxes },
  { to: "/dns", label: "DNS", icon: Globe },
  { to: "/security", label: "Security", icon: ShieldCheck },
  { to: "/firewall", label: "Firewall", icon: Flame },
]
const system = [
  { to: "/integrations", label: "Integrations", icon: Plug },
  { to: "/audit", label: "Audit log", icon: History },
]

function NavGroup({
  label,
  items,
  badges = {},
}: {
  label: string
  items: typeof main
  badges?: Record<string, number>
}) {
  const { pathname } = useLocation()
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{label}</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => {
          const active = "end" in item && item.end ? pathname === item.to : pathname.startsWith(item.to)
          return (
            <SidebarMenuItem key={item.to}>
              <SidebarMenuButton
                asChild
                isActive={active}
                tooltip={item.label}
                className="data-active:bg-primary/10 data-active:text-primary dark:data-active:bg-primary/15"
              >
                <NavLink to={item.to} end={"end" in item && item.end}>
                  <item.icon />
                  <span>{item.label}</span>
                </NavLink>
              </SidebarMenuButton>
              {!!badges[item.to] && (
                <SidebarMenuBadge className="bg-primary text-primary-foreground">{badges[item.to]}</SidebarMenuBadge>
              )}
            </SidebarMenuItem>
          )
        })}
      </SidebarMenu>
    </SidebarGroup>
  )
}

function UserMenu() {
  const { data: me } = useMe()
  const { theme, setTheme } = useTheme()
  const user = me?.user ?? "…"
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
          <Avatar className="size-8 rounded-lg">
            <AvatarFallback className="rounded-lg">{user.slice(0, 2).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="grid flex-1 text-left text-sm leading-tight">
            <span className="truncate font-medium">{user}</span>
            <span className="text-muted-foreground truncate text-xs">Administrator</span>
          </div>
          <ChevronsUpDown className="ml-auto size-4" />
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
          <DropdownMenuRadioItem value="light">
            <Sun /> Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <Moon /> Dark
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">
            <Monitor /> System
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <a href="/auth/logout">
            <LogOut /> Sign out
          </a>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function AppLayout() {
  const [assistantOpen, setAssistantOpen] = useAssistantOpen()
  const missingDns = useDnsAlerts(assistantOpen)
  const assistantCount = useAssistantCount()
  return (
    <SidebarProvider>
      <Sidebar collapsible="icon">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="lg" asChild>
                <Link to="/">
                  <div className="bg-primary text-primary-foreground flex aspect-square size-8 items-center justify-center rounded-lg text-[10px] font-semibold">
                    NCC
                  </div>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-semibold">Nivrox Cloud Console</span>
                    <span className="text-muted-foreground truncate text-xs">Management VPS</span>
                  </div>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <NavGroup label="Infrastructure" items={main} badges={{ "/dns": missingDns }} />
          <NavGroup label="System" items={system} />
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <UserMenu />
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
          <span className="text-muted-foreground text-sm">Nivrox Cloud Console</span>
          <Button
            variant={assistantOpen ? "secondary" : "ghost"}
            size="sm"
            className="ml-auto"
            onClick={() => setAssistantOpen(!assistantOpen)}
            aria-pressed={assistantOpen}
          >
            <Sparkles className="text-primary" /> Assistant
            {assistantCount > 0 && <Badge className="ml-0.5">{assistantCount}</Badge>}
          </Button>
        </header>
        <div className="flex flex-1 flex-col gap-6 p-4 md:p-6">
          <Suspense fallback={<Skeleton className="h-64 w-full" />}>
            <Outlet />
          </Suspense>
        </div>
      </SidebarInset>
      <AssistantPanel open={assistantOpen} onOpenChange={setAssistantOpen} />
    </SidebarProvider>
  )
}
