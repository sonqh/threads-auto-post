import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Studio is a separate entry. The API serves its data only when STUDIO_TRUSTED_OPERATOR is on.
const Studio = lazy(() => import('./studio-v2/main.tsx'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {location.pathname.replace(/\/$/, '') === '/studio-v2'
      ? <Suspense fallback={<p role="status">Loading Studio…</p>}><Studio /></Suspense>
      : <App />}
  </StrictMode>,
)
