import React from 'react'
import ReactDOM from 'react-dom/client'
import './theme.css'
import App from './App'
import './index.css'
import { applyUi, loadUi } from './utils/uiSettings'

applyUi(loadUi())

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
