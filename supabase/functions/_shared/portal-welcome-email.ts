export type WelcomeEmailStatus = 'sent' | 'failed'
type Portal = 'team' | 'league'
type WelcomeRecipient = { email: string; userId: string; portal: Portal; organizationId?: string }

const DEFAULT_URLS = {
  team: 'https://team.uslplayers.org',
  league: 'https://usl-league-portal-o3d2k.ondigitalocean.app',
}
const escape = (value: string) => value.replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)

export function welcomeEmail(portal: Portal, email: string, baseUrl: string) {
  const url = new URL(baseUrl)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid portal URL')
  const loginUrl = new URL('/login', url).href
  const name = portal === 'team' ? 'USL Team Portal' : 'USL League Portal'
  const intro = `You now have access to the ${name} and can start using the app.`
  return {
    subject: `You can now use the ${name}`,
    text: `${intro}\n\nOpen the portal: ${loginUrl}\n\nSign in with ${email}. Request a sign-in code, then enter the code sent to your email. No password is needed.\n\nUSL Players Association`,
    html: `<h1>Welcome to the ${name}</h1><p>${intro}</p><p><a href="${escape(loginUrl)}">Open the ${name}</a></p><p>Sign in with <strong>${escape(email)}</strong>. Request a sign-in code, then enter the code sent to your email. No password is needed.</p><p>USL Players Association</p>`,
  }
}

/** Called only after access is committed. Email outages must never undo access. */
export async function sendWelcomeEmail(recipient: WelcomeRecipient): Promise<WelcomeEmailStatus> {
  try {
    if (Deno.env.get('PORTAL_WELCOME_EMAIL_DISABLED') === 'true') return 'failed'
    const apiKey = Deno.env.get('RESEND_API_KEY')
    const from = Deno.env.get('PORTAL_WELCOME_EMAIL_FROM') || Deno.env.get('APPROVALS_EMAIL_FROM') || Deno.env.get('AUTH_SENDER_EMAIL')
    if (!apiKey || !from) {
      console.error('portal welcome email is not configured')
      return 'failed'
    }
    const baseUrl = Deno.env.get(recipient.portal === 'team' ? 'APPROVALS_PORTAL_URL' : 'LEAGUE_APPROVALS_PORTAL_URL') || DEFAULT_URLS[recipient.portal]
    const email = recipient.email.trim().toLowerCase()
    const message = welcomeEmail(recipient.portal, email, baseUrl)
    const to = Deno.env.get('PORTAL_WELCOME_EMAIL_REDIRECT_TO')?.trim() || email
    // Keep retries identical so a timeout cannot result in duplicate messages.
    const idempotencyKey = `portal-welcome/${recipient.portal}/${recipient.userId}${recipient.organizationId ? `/${recipient.organizationId}` : ''}`
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({ from, to: [to], ...message }),
          signal: AbortSignal.timeout(10000),
        })
        await response.text()
        if (response.ok) return 'sent'
        console.error('portal welcome email rejected', response.status)
        if (response.status !== 429 && response.status < 500) return 'failed'
      } catch {
        console.error('portal welcome email request failed')
      }
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 500))
    }
  } catch {
    console.error('portal welcome email failed')
  }
  return 'failed'
}
