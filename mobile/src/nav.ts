import { createStackNavigator, useNavigation, useRoute } from 'nitro-ui-navigation'
import type { Tool } from './places'
import type { Box } from './store'

export type Routes = {
  Main: { box?: Box } | undefined
  Thread: { id: string; focus?: Box }
  Compose: { mode: 'new' | 'reply' | 'replyAll' | 'forward'; messageId?: string; to?: string; subject?: string }
  Search: undefined
  CatchUp: { set: CatchUpSet }
  Tool: { tool: Tool }
}

export type CatchUpSet = 'unread' | 'all' | 'people' | 'news' | 'later'

export const Stack = createStackNavigator<Routes>()

type Nav = {
  navigate<K extends keyof Routes>(name: K, params?: Routes[K]): void
  push<K extends keyof Routes>(name: K, params?: Routes[K]): void
  goBack(): void
  setOptions(o: Record<string, unknown>): void
  replace?<K extends keyof Routes>(name: K, params?: Routes[K]): void
}

export function useNav(): Nav {
  return useNavigation() as unknown as Nav
}

export function useParams<K extends keyof Routes>(): Routes[K] {
  return (useRoute() as unknown as { params: Routes[K] }).params
}
