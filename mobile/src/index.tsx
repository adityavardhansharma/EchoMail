// The runtime shims must load before Convex.
import './runtime/shims'
import { registerApp } from 'nitro-ui-renderer'
import { App } from './App'

registerApp(App)
