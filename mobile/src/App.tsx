// EchoMail for Android: the session gate, then one stack. Signing in replaces the sign-in screen, so Back from
// the inbox leaves the app and never returns to sign-in.
import { useEffect } from 'react'
import { ConvexProvider } from 'convex/react'
import { NavigationContainer } from 'nitro-ui-navigation'
import { convex, SessionProvider, useSession } from './backend'
import { Stack } from './nav'
import { CatchUpScreen } from './screens/CatchUp'
import { ComposeScreen } from './screens/Compose'
import { MainScreen } from './screens/Main'
import { SearchScreen } from './screens/Search'
import { SignInScreen } from './screens/SignIn'
import { ThreadScreen } from './screens/Thread'
import { ToolScreen } from './screens/Tool'
import { threads } from './store'

function Gate() {
  const { token } = useSession()
  useEffect(() => {
    if (token) void threads.start(token).catch(() => {})
    else threads.stop()
  }, [token])
  if (!token) return <SignInScreen />
  return (
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="Main" component={MainScreen} />
        <Stack.Screen name="Thread" component={ThreadScreen} />
        <Stack.Screen name="Compose" component={ComposeScreen} />
        <Stack.Screen name="Search" component={SearchScreen} />
        <Stack.Screen name="CatchUp" component={CatchUpScreen} />
        <Stack.Screen name="Tool" component={ToolScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  )
}

export function App() {
  return (
    <ConvexProvider client={convex}>
      <SessionProvider>
        <Gate />
      </SessionProvider>
    </ConvexProvider>
  )
}
