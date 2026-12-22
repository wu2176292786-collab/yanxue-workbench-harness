import { createRoot } from 'react-dom/client'
import { LearningTab } from '../src/client/LearningTab.tsx'
import { CONTEXT_CSS } from '../src/client/styles.ts'

const style = document.createElement('style')
style.textContent = CONTEXT_CSS
document.head.append(style)
createRoot(document.body).render(<div data-ctx=""><div className="cx-page"><LearningTab /></div></div>)
