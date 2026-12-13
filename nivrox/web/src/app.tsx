import { lazy } from "react"
import { BrowserRouter, Route, Routes } from "react-router-dom"
import { AppLayout } from "@/components/app-layout"

// one chunk per page: charts (recharts) only load on the server detail page
const OverviewPage = lazy(() => import("@/pages/overview").then((m) => ({ default: m.OverviewPage })))
const ServersPage = lazy(() => import("@/pages/servers").then((m) => ({ default: m.ServersPage })))
const ServerDetailPage = lazy(() => import("@/pages/server-detail").then((m) => ({ default: m.ServerDetailPage })))
const ServerNewPage = lazy(() => import("@/pages/server-new").then((m) => ({ default: m.ServerNewPage })))
const AppsPage = lazy(() => import("@/pages/apps").then((m) => ({ default: m.AppsPage })))
const SecurityPage = lazy(() => import("@/pages/security").then((m) => ({ default: m.SecurityPage })))
const FirewallPage = lazy(() => import("@/pages/firewall").then((m) => ({ default: m.FirewallPage })))
const IntegrationsPage = lazy(() => import("@/pages/integrations").then((m) => ({ default: m.IntegrationsPage })))
const DnsPage = lazy(() => import("@/pages/dns").then((m) => ({ default: m.DnsPage })))
const AuditPage = lazy(() => import("@/pages/audit").then((m) => ({ default: m.AuditPage })))
const NotFoundPage = lazy(() => import("@/pages/not-found").then((m) => ({ default: m.NotFoundPage })))

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<OverviewPage />} />
          <Route path="servers" element={<ServersPage />} />
          <Route path="servers/new" element={<ServerNewPage />} />
          <Route path="servers/:name" element={<ServerDetailPage />} />
          <Route path="apps" element={<AppsPage />} />
          <Route path="dns" element={<DnsPage />} />
          <Route path="security" element={<SecurityPage />} />
          <Route path="firewall" element={<FirewallPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="audit" element={<AuditPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
