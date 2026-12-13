import { expect, it } from 'vitest'
import { compose, gmailRaw } from '../supabase/functions/_shared/email.ts'

const mail = {
  to: 'priya@example.com', from: 'bot@example.com', inviterName: 'Åsa <b>', inviterEmail: 'asa@example.com',
  groupName: 'R&D\r\nBcc: all@example.com', role: 'editor' as const, message: '<script>hi</script>', link: 'https://x.test/?join=abc',
}
it('escapes everything people typed', () => {
  const { html, text } = compose(mail)
  expect(html).not.toContain('<script>')
  expect(html).toContain('R&amp;D')
  expect(text).toContain(mail.link)
})
it('builds one valid message that cannot gain extra headers', () => {
  const raw = Buffer.from(gmailRaw(mail), 'base64url').toString('utf8')
  const head = raw.split('\r\n\r\n')[0]
  expect(head.split('\r\n').map((l) => l.split(':')[0])).toEqual(['From', 'To', 'Reply-To', 'Subject', 'MIME-Version', 'Content-Type'])
  expect(head).toMatch(/Subject: =\?UTF-8\?B\?/)
})
