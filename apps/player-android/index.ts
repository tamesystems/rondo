import { createElement } from 'react'
import { registerRootComponent } from 'expo'
import Constants from 'expo-constants'

import { AndroidPlayerApp } from './src/App.tsx'

function Root() {
  return createElement(AndroidPlayerApp, { appExtra: Constants.expoConfig?.extra })
}

registerRootComponent(Root)
