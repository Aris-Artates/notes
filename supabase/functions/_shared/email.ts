/** Builds the invitation email. No Deno or npm imports, so the app's tests can run it directly. */

export interface InviteEmail {
  to: string
  from: string
  inviterName: string
  inviterEmail: string
  groupName: string
  role: 'editor' | 'viewer'
  message: string
  link: string
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const oneLine = (s: string) => s.replace(/[\r\n]+/g, ' ').trim()

const toBase64 = (s: string) => {
  let bin = ''
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b)
  return btoa(bin)
}
/** RFC 2047, so names and group titles in any language survive the subject line. */
const header = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${toBase64(s)}?=`)
const wrap = (s: string) => s.replace(/.{76}/g, '$&\r\n')

export function compose(m: InviteEmail) {
  const subject = oneLine(`${m.inviterName} invited you to ${m.groupName}`)
  const can = m.role === 'viewer' ? 'read' : 'read and edit'
  const note = m.message.trim().slice(0, 1000)
  const text = [
    `${m.inviterName} (${m.inviterEmail}) invited you to the group “${m.groupName}” in Sotto. You will be able to ${can} its notes.`,
    ...(note ? ['', note] : []),
    '',
    `Join: ${m.link}`,
    '',
    `Sign in with Google as ${m.to}. The link works once and expires in 14 days. If you were not expecting this, ignore it.`,
  ].join('\n')
  const html = `<!doctype html><html><body style="margin:0;background:#f5f6f8;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#171a21">
<div style="max-width:480px;margin:0 auto;padding:32px 20px"><div style="background:#fff;border:1px solid #dcdfe6;border-radius:12px;padding:28px">
<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3">${escape(m.inviterName)} invited you to ${escape(m.groupName)}</h1>
<p style="margin:0 0 16px;line-height:1.5">You will be able to ${can} the notes in this Sotto group.</p>
${note ? `<p style="margin:0 0 16px;padding:12px 14px;background:#f5f6f8;border-radius:8px;line-height:1.5;white-space:pre-wrap">${escape(note)}</p>` : ''}
<p style="margin:24px 0"><a href="${escape(m.link)}" style="display:inline-block;background:#2742c9;color:#fff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px">Join the group</a></p>
<p style="margin:0;font-size:13px;line-height:1.5;color:#5b6270">Sign in with Google as ${escape(m.to)}. The link works once and expires in 14 days. Sent by ${escape(m.inviterEmail)}. If you were not expecting this, ignore it.</p>
</div></div></body></html>`
  return { subject, text, html }
}

/** The whole message as the Gmail API wants it: RFC 822, base64url. */
export function gmailRaw(m: InviteEmail): string {
  const { subject, text, html } = compose(m)
  const boundary = `sotto-${crypto.randomUUID()}`
  const part = (type: string, body: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(toBase64(body))}\r\n`
  const mime = [
    `From: ${header(`${oneLine(m.inviterName).replace(/["<>]/g, '')} via Sotto`)} <${oneLine(m.from)}>`,
    `To: ${oneLine(m.to)}`,
    `Reply-To: ${oneLine(m.inviterEmail)}`,
    `Subject: ${header(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    part('text/plain', text) + part('text/html', html) + `--${boundary}--`,
  ].join('\r\n')
  return toBase64(mime).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
