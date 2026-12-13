import { createRoot } from 'react-dom/client'
import { boot } from './app'
import './index.css'
import { App, Safety } from './ui/App'

void boot()
createRoot(document.getElementById('root')!).render(
  <Safety>
    <App />
  </Safety>,
)
