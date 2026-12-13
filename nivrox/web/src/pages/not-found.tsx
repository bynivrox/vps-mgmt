import { Link } from "react-router-dom"
import { Compass } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Empty, PageHeader } from "@/components/console"

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Not found" />
      <Empty icon={Compass}>
        This page doesn't exist.
        <Button variant="outline" size="sm" asChild>
          <Link to="/">Back to overview</Link>
        </Button>
      </Empty>
    </>
  )
}
