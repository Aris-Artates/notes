import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import { useMemo } from 'react'
import { resolveLink } from '../core/markdown'
import type { Note } from '../core/types'

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

const marked = new Marked({
  gfm: true,
  breaks: true,
  extensions: [
    {
      name: 'wiki',
      level: 'inline',
      start: (src) => src.indexOf('[['),
      tokenizer(src) {
        const m = /^\[\[([^\]\n|#]+)(?:#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/.exec(src)
        return m ? { type: 'wiki', raw: m[0], target: m[1].trim(), label: (m[2] ?? m[1]).trim() } : undefined
      },
      renderer: (token) => `<a href="#" data-wiki="${escape(token.target)}">${escape(token.label)}</a>`,
    },
  ],
})

const purify = DOMPurify(window)
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A' && !node.hasAttribute('data-wiki')) {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noopener noreferrer')
  }
})

export function Reading({ note, notes, onFollow }: { note: Note; notes: Note[]; onFollow: (target: string) => void }) {
  const html = useMemo(() => {
    const body = note.content.replace(/^---\n[\s\S]*?\n---\n/, '')
    const dom = purify.sanitize(marked.parse(body, { async: false }), {
      FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select'],
      FORBID_ATTR: ['style', 'id', 'class'],
      RETURN_DOM_FRAGMENT: true,
    })!
    for (const a of dom.querySelectorAll('[data-wiki]')) {
      if (!resolveLink(a.getAttribute('data-wiki')!, notes)) a.classList.add('missing')
    }
    const box = document.createElement('div')
    box.append(dom)
    return box.innerHTML
  }, [note.content, notes])
  return (
    <div
      className="prose-note pb-[40vh]"
      onClick={(e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>('[data-wiki]')
        if (!link) return
        e.preventDefault()
        onFollow(link.dataset.wiki!)
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
