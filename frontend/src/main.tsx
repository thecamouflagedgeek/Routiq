import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { loadMemories } from './services/memoryStore'

// Saved places are ready in a few milliseconds; a stuck database must not hold the app up.
void Promise.race([loadMemories(), new Promise(resolve => setTimeout(resolve, 1200))]).then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
