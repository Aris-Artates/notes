import { ChevronDown, Play, Square } from 'lucide-react'
import { useState } from 'react'
import { GUIDE, type GuideTopic } from '../guide'
import { Button, Modal } from './kit'

/** The GIF, or all its steps in one still picture for people who turned animations off, with a button to play it. */
function Picture({ topic }: { topic: GuideTopic }) {
  const [play, setPlay] = useState(false)
  return (
    <>
      <picture>
        {!play && <source srcSet={`/guide/${topic.id}.png`} media="(prefers-reduced-motion: reduce)" />}
        <img src={`/guide/${topic.id}.gif`} alt={`Animation: ${topic.steps.join(' ')}`} loading="lazy" width={800} height={500} className="h-auto w-full rounded-lg border border-line" />
      </picture>
      <div className="mt-3 hidden motion-reduce:block">
        <Button onClick={() => setPlay(!play)}>
          {play ? <Square size={16} /> : <Play size={16} />}
          {play ? 'Show still picture' : 'Play animation'}
        </Button>
      </div>
    </>
  )
}

export function GuideModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="How to use Sotto" onClose={onClose} wide>
      <div className="divide-y divide-line">
        {GUIDE.map((t, i) => (
          // One topic open at a time, and a picture only loads once its topic is open.
          <details key={t.id} name="guide" open={i === 0} className="group">
            <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-3 font-semibold">
              {t.title}
              <ChevronDown size={18} className="shrink-0 text-soft group-open:rotate-180" />
            </summary>
            <div className="pb-5">
              <Picture topic={t} />
              <ol className="mt-3 list-decimal space-y-1 pl-5">
                {t.steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ol>
              {t.notes && (
                <ul className="mt-3 space-y-1.5 text-sm text-soft">
                  {t.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        ))}
      </div>
    </Modal>
  )
}
