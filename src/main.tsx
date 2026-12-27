import React from 'react'
import ReactDOM from 'react-dom/client'
import './theme.css'
import './index.css'
import { cloudOn } from './cloud/config'
import { applyUi, loadUi } from './utils/uiSettings'

applyUi(loadUi())

// with accounts switched on the app opens after signing in; without them it opens straight away
const Root = React.lazy((): Promise<{ default: React.ComponentType }> => (cloudOn ? import('./cloud/CloudRoot') : import('./App')))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={null}>
      <Root />
    </React.Suspense>
  </React.StrictMode>,
)
