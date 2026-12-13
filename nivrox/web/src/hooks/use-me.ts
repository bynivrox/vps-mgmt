import { useQuery } from "@tanstack/react-query"
import { api, type Me } from "@/lib/api"

/** The signed-in user and client settings (icon CDN); loaded once per session. */
export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => api.get<Me>("/me"), staleTime: Infinity })
}
