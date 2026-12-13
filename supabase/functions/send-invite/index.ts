/**
 * Creates an invitation and emails its join link, through the Gmail API or any SMTP server.
 *
 * Secrets (supabase secrets set …):
 *   APP_URL                                                   where the app is served, used for the link
 *   GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, MAIL_FROM     to send with the Gmail API
 *   SMTP_HOST, SMTP_PORT (465), SMTP_USER, SMTP_PASS, MAIL_FROM              to send with SMTP
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer@7'
import { compose, gmailRaw, type InviteEmail } from '../_shared/email.ts'
import { cors, json } from '../_shared/http.ts'

const env = (k: string) => Deno.env.get(k) ?? ''

async function viaGmail(mail: InviteEmail) {
  const token = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: env('GMAIL_CLIENT_ID'),
      client_secret: env('GMAIL_CLIENT_SECRET'),
      refresh_token: env('GMAIL_REFRESH_TOKEN'),
      grant_type: 'refresh_token',
    }),
  })
  if (!token.ok) throw new Error(`Google refused the refresh token (${token.status})`)
  const { access_token } = await token.json()
  const sent = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: gmailRaw(mail) }),
  })
  if (!sent.ok) throw new Error(`Gmail did not accept the message (${sent.status})`)
}

async function viaSmtp(mail: InviteEmail) {
  const port = Number(env('SMTP_PORT') || 465)
  const transport = nodemailer.createTransport({
    host: env('SMTP_HOST'),
    port,
    secure: port === 465,
    auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS') },
  })
  const { subject, text, html } = compose(mail)
  await transport.sendMail({
    from: { name: `${mail.inviterName} via Sotto`, address: mail.from },
    to: mail.to,
    replyTo: mail.inviterEmail,
    subject,
    text,
    html,
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const { spaceId, email, role, message } = await req.json()
    // Runs as the caller, so create_invite itself checks that they own the group.
    const db = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })
    const { data, error } = await db.rpc('create_invite', { p_space: spaceId, p_email: email, p_role: role })
    if (error) return json({ error: error.message }, 400)

    const app = env('APP_URL')
    if (!app) return json({ error: 'APP_URL is not set on the server.' }, 500)
    const link = new URL(app)
    link.searchParams.set('join', data.token)

    const mail: InviteEmail = {
      to: data.email,
      from: env('MAIL_FROM') || env('SMTP_USER'),
      inviterName: data.inviterName,
      inviterEmail: data.inviterEmail,
      groupName: data.groupName,
      role,
      message: String(message ?? ''),
      link: link.href,
    }
    try {
      if (env('GMAIL_REFRESH_TOKEN')) await viaGmail(mail)
      else if (env('SMTP_HOST')) await viaSmtp(mail)
      else return json({ link: link.href, emailed: false, problem: 'No email service is set up yet.' })
    } catch (e) {
      console.error('invite email failed:', e)
      return json({ link: link.href, emailed: false, problem: 'The email could not be sent.' })
    }
    return json({ link: link.href, emailed: true })
  } catch (e) {
    console.error(e)
    return json({ error: 'Something went wrong while creating the invitation.' }, 500)
  }
})
