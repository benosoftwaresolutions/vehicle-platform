import { Resend } from "resend"
import { legalIdentityLine } from "@/app/lib/company"
import { unsubscribePageUrl, unsubscribeOneClickUrl } from "@/app/lib/unsubscribe"

const FROM = process.env.RESEND_FROM ?? "onboarding@resend.dev"

// ---------------------------------------------------------------------------
// HTML escaping for email bodies
//
// Customer names, booking notes and garage messages are typed by users. If
// they were dropped into the HTML as-is, someone could book under a "name"
// containing a link or fake "update your card" button, and it would arrive in
// a genuine email from our domain. So every email body is built with the
// html`...` tag below, which escapes each ${value} by default. Fragments we
// build ourselves (buttons, tables, other html`...` blocks) are SafeHtml and
// pass through untouched. Escaping is the default, so it can't be forgotten.
// Subject lines are plain text, not HTML, so they're left as they are.
// ---------------------------------------------------------------------------

class SafeHtml {
  constructor(readonly value: string) {}
  toString() { return this.value }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

type HtmlValue = SafeHtml | string | number | null | undefined | false | HtmlValue[]

function renderValue(v: HtmlValue): string {
  if (v instanceof SafeHtml) return v.value
  if (Array.isArray(v)) return v.map(renderValue).join("")
  if (v === null || v === undefined || v === false) return ""
  return escapeHtml(String(v))
}

export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): SafeHtml {
  let out = strings[0]
  values.forEach((v, i) => { out += renderValue(v) + strings[i + 1] })
  return new SafeHtml(out)
}

/** User text that may contain line breaks: escaped first, then newlines become <br>. */
function multiline(text: string): SafeHtml {
  return new SafeHtml(escapeHtml(text).replace(/\r?\n/g, "<br>"))
}

/** Only allow http(s) links from user-entered URLs (blocks javascript: and similar). */
function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null
  } catch {
    return null
  }
}

// Canonical www URL — the apex 307-redirects and some mail clients mishandle that.
const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "https://www.fyca.co.uk").replace(/\/$/, "")

// Bulletproof email button (table-based so it renders in Outlook too)
function emailButton(label: string, href: string): SafeHtml {
  return html`<table cellpadding="0" cellspacing="0" style="margin-top:24px;">
    <tr>
      <td style="background:#111110;border-radius:100px;">
        <a href="${href}" style="display:inline-block;padding:13px 28px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">${label}</a>
      </td>
    </tr>
  </table>`
}

// Lazy-initialise so missing key doesn't crash the build
function getResend() {
  const key = process.env.RESEND_API_KEY
  if (!key) throw new Error("RESEND_API_KEY environment variable is not set")
  return new Resend(key)
}

async function sendWithRetry(payload: Parameters<Resend["emails"]["send"]>[0], attempts = 3): Promise<void> {
  const resend = getResend()
  for (let i = 0; i < attempts; i++) {
    const { error } = await resend.emails.send(payload)
    if (!error) return
    if (i < attempts - 1) await new Promise(r => setTimeout(r, 500 * 2 ** i))
    else {
      console.error("[email] Failed after", attempts, "attempts:", error, "| subject:", payload.subject)
      throw new Error(`Email delivery failed: ${error?.message ?? "unknown error"}`)
    }
  }
}

function formatDate(date: Date | string): string {
  return new Date(date).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  })
}

// footerExtra: extra footer line, e.g. the unsubscribe link on reminder emails.
function emailBase(content: SafeHtml, footerExtra?: SafeHtml): string {
  const identity = legalIdentityLine()
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width">
</head>
<body style="margin:0;padding:0;background:#f4f3ef;font-family:system-ui,-apple-system,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3ef;padding:40px 20px;">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;">

        <!-- Header -->
        <tr>
          <td style="padding-bottom:24px;">
            <table cellpadding="0" cellspacing="0">
              <tr>
                <td style="background:#111110;border-radius:11px;width:28px;height:28px;text-align:center;vertical-align:middle;">
                  <span style="color:#ffffff;font-size:16px;font-weight:700;line-height:28px;letter-spacing:-0.04em;font-family:Georgia,serif;">F</span>
                </td>
                <td style="padding-left:8px;">
                  <div style="font-size:16px;font-weight:700;color:#111110;letter-spacing:-0.04em;line-height:1;">Fyca</div>
                  <div style="font-size:8px;font-weight:500;color:#aaa9a4;letter-spacing:0.13em;text-transform:uppercase;line-height:1;margin-top:2px;">Fix Your Car Anywhere</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Card -->
        <tr>
          <td style="background:#ffffff;border-radius:14px;padding:32px;border:0.5px solid rgba(0,0,0,0.08);">
            ${content}
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding-top:20px;text-align:center;font-size:12px;color:#6b6a66;">
            Fyca — Fix Your Car Anywhere · fyca.co.uk
            ${identity ? html`<br>${identity}` : ""}
            ${footerExtra ?? ""}
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`
}

/** Footer line + List-Unsubscribe headers for MOT/service reminders. */
function reminderUnsubscribe(userId: string): { footer: SafeHtml; headers: Record<string, string> } {
  const page = unsubscribePageUrl(userId)
  const oneClick = unsubscribeOneClickUrl(userId)
  const footer = page
    ? html`<br><br>You're getting this because you added this vehicle to Fyca. <a href="${page}" style="color:#6b6a66;">Unsubscribe from MOT &amp; service reminders</a>`
    : html`<br><br>To stop these reminders, reply to this email or contact hello@fyca.co.uk.`
  const headers: Record<string, string> = oneClick
    ? { "List-Unsubscribe": `<${oneClick}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
    : {}
  return { footer, headers }
}

function dataTable(rows: [string, string][]): SafeHtml {
  return html`<table cellpadding="0" cellspacing="0" width="100%" style="margin-top:16px;">
    ${rows.map(([label, value]) => html`
      <tr>
        <td style="padding:8px 0;border-bottom:0.5px solid rgba(0,0,0,0.07);font-size:13px;color:#6b6a66;width:140px;vertical-align:top;">${label}</td>
        <td style="padding:8px 0;border-bottom:0.5px solid rgba(0,0,0,0.07);font-size:13px;color:#111110;font-weight:500;">${value}</td>
      </tr>`)}
  </table>`
}

export async function sendNewBookingToGarage({
  garageOwnerEmail,
  garageName,
  customerName,
  customerEmail,
  service,
  date,
  time,
  registration,
  bookingId,
}: {
  garageOwnerEmail: string
  garageName: string
  customerName: string
  customerEmail: string
  service: string
  date: Date
  time: string
  registration: string
  bookingId: string
}) {
  await sendWithRetry({
    from: FROM,
    to: garageOwnerEmail,
    subject: `New booking request — ${service} on ${formatDate(date)}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">New Booking Request</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;">You have a new booking request at <strong style="color:#111110;">${garageName}</strong>.</p>
      ${dataTable([
        ["Service", service],
        ["Date", formatDate(date)],
        ["Time", time],
        ["Registration", registration],
        ["Customer", customerName],
        ["Customer email", customerEmail],
        ["Booking ID", bookingId],
      ])}
      <p style="margin-top:24px;font-size:14px;color:#444441;">Accept or decline this booking from your dashboard.</p>
      ${emailButton("View booking", `${APP_URL}/garage-dashboard`)}
    `),
  })
}

export async function sendBookingConfirmedToCustomer({
  customerEmail,
  customerName,
  garageName,
  garageAddress,
  service,
  date,
  time,
  registration,
}: {
  customerEmail: string
  customerName: string
  garageName: string
  garageAddress: string
  service: string
  date: Date
  time: string
  registration: string
}) {
  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    subject: `Booking confirmed — ${service} at ${garageName}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your booking is confirmed</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;">Hi ${customerName}, your booking has been accepted by <strong style="color:#111110;">${garageName}</strong>.</p>
      ${dataTable([
        ["Service", service],
        ["Date", formatDate(date)],
        ["Time", time],
        ["Registration", registration],
        ["Garage", garageName],
        ["Address", garageAddress],
      ])}
      <p style="margin-top:24px;font-size:14px;color:#444441;">Please arrive a few minutes before your appointment time.</p>
    `),
  })
}

export async function sendAlternativeAcceptedToGarage({
  garageOwnerEmail,
  garageName,
  customerName,
  service,
  confirmedDate,
  confirmedTime,
  registration,
}: {
  garageOwnerEmail: string
  garageName: string
  customerName: string
  service: string
  confirmedDate: Date
  confirmedTime: string
  registration: string
}) {
  await sendWithRetry({
    from: FROM,
    to: garageOwnerEmail,
    subject: `Customer accepted alternative — ${service} on ${formatDate(confirmedDate)}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Customer Accepted Alternative Slot</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;"><strong style="color:#111110;">${customerName}</strong> has accepted the alternative time you offered at <strong style="color:#111110;">${garageName}</strong>.</p>
      ${dataTable([
        ["Service", service],
        ["Date", formatDate(confirmedDate)],
        ["Time", confirmedTime],
        ["Registration", registration],
      ])}
      <p style="margin-top:24px;font-size:14px;color:#444441;">This booking is now confirmed.</p>
      ${emailButton("Open dashboard", `${APP_URL}/garage-dashboard`)}
    `),
  })
}

export async function sendAlternativeDeclinedToGarage({
  garageOwnerEmail,
  garageName,
  customerName,
  service,
  date,
  time,
}: {
  garageOwnerEmail: string
  garageName: string
  customerName: string
  service: string
  date: Date
  time: string
}) {
  await sendWithRetry({
    from: FROM,
    to: garageOwnerEmail,
    subject: `Customer declined alternative — ${service}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Customer Declined Alternative Slot</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0;"><strong style="color:#111110;">${customerName}</strong> has declined the alternative time you offered at <strong style="color:#111110;">${garageName}</strong> for <strong style="color:#111110;">${service}</strong> on <strong style="color:#111110;">${formatDate(date)} at ${time}</strong>.</p>
      <p style="margin-top:16px;font-size:14px;color:#444441;">The booking has been closed.</p>
    `),
  })
}

export async function sendWalkInBookingToGarage({
  garageOwnerEmail,
  garageName,
  customerName,
  customerPhone,
  customerEmail,
  service,
  date,
  time,
  registration,
}: {
  garageOwnerEmail: string
  garageName: string
  customerName: string
  customerPhone?: string
  customerEmail?: string
  service: string
  date: Date
  time: string
  registration: string
}) {
  const contactRows: [string, string][] = []
  if (customerPhone) contactRows.push(["Phone", customerPhone])
  if (customerEmail) contactRows.push(["Email", customerEmail])

  await sendWithRetry({
    from: FROM,
    to: garageOwnerEmail,
    subject: `Walk-in booked — ${service} on ${formatDate(date)}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Walk-in Booking Created</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;">A walk-in booking has been added to <strong style="color:#111110;">${garageName}</strong>.</p>
      ${dataTable([
        ["Service", service],
        ["Date", formatDate(date)],
        ["Time", time],
        ["Registration", registration],
        ["Customer", customerName],
        ...contactRows,
      ])}
    `),
  })
}

export async function sendWalkInConfirmationToCustomer({
  customerEmail,
  customerName,
  garageName,
  garageAddress,
  garagePhone,
  service,
  date,
  time,
  registration,
}: {
  customerEmail: string
  customerName: string
  garageName: string
  garageAddress: string
  garagePhone?: string | null
  service: string
  date: Date
  time: string
  registration: string
}) {
  const rows: [string, string][] = [
    ["Service", service],
    ["Date", formatDate(date)],
    ["Time", time],
    ["Registration", registration],
    ["Garage", garageName],
    ["Address", garageAddress],
  ]
  if (garagePhone) rows.push(["Garage phone", garagePhone])

  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    subject: `Booking confirmed — ${service} at ${garageName}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your booking is confirmed</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;">Hi ${customerName}, <strong style="color:#111110;">${garageName}</strong> has booked you in.</p>
      ${dataTable(rows)}
      <p style="margin-top:24px;font-size:14px;color:#444441;">Please arrive a few minutes before your appointment time. Need to change it? Contact the garage directly.</p>
    `),
  })
}

export async function sendBookingRescheduledToCustomer({
  customerEmail,
  customerName,
  garageName,
  garageAddress,
  service,
  oldDate,
  oldTime,
  newDate,
  newTime,
  registration,
}: {
  customerEmail: string
  customerName: string
  garageName: string
  garageAddress: string
  service: string
  oldDate: Date
  oldTime: string
  newDate: Date
  newTime: string
  registration: string
}) {
  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    subject: `Booking rescheduled — ${service} at ${garageName}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your booking has been rescheduled</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 16px;">Hi ${customerName}, <strong style="color:#111110;">${garageName}</strong> has moved your booking to a new time.</p>
      <p style="font-size:13px;color:#6b6a66;margin:0 0 4px;">Previous slot</p>
      ${dataTable([
        ["Service", service],
        ["Date", formatDate(oldDate)],
        ["Time", oldTime],
        ["Registration", registration],
      ])}
      <p style="font-size:13px;color:#6b6a66;margin:16px 0 4px;">New slot</p>
      ${dataTable([
        ["Date", formatDate(newDate)],
        ["Time", newTime],
        ["Garage", garageName],
        ["Address", garageAddress],
      ])}
      <p style="margin-top:24px;font-size:14px;color:#444441;">If this new time does not work for you, please contact the garage directly or cancel via the app.</p>
    `),
  })
}

export async function sendMessageToCustomer({
  customerEmail,
  customerName,
  garageName,
  service,
  date,
  time,
  message,
}: {
  customerEmail: string
  customerName: string
  garageName: string
  service: string
  date: Date
  time: string
  message: string
}) {
  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    subject: `Message from ${garageName} about your booking`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Message from ${garageName}</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 16px;">Hi ${customerName}, you have a message regarding your <strong style="color:#111110;">${service}</strong> booking on <strong style="color:#111110;">${formatDate(date)} at ${time}</strong>.</p>
      <div style="background:#f4f3ef;border-radius:10px;padding:16px 20px;font-size:14px;color:#111110;line-height:1.6;">${multiline(message)}</div>
      <p style="margin-top:20px;font-size:13px;color:#6b6a66;">This message was sent via Fyca on behalf of ${garageName}. To reply, contact the garage directly.</p>
    `),
  })
}

export async function sendJobCompletedToCustomer({
  customerEmail,
  customerName,
  garageName,
  service,
  date,
  registration,
  jobValue,
  garageId,
  googleReviewUrl,
}: {
  customerEmail: string
  customerName: string
  garageName: string
  service: string
  date: Date
  registration: string
  jobValue?: number | null
  garageId: string
  googleReviewUrl?: string
}) {
  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    subject: `Your car is ready — ${service} at ${garageName}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your car is ready</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;">Hi ${customerName}, your <strong style="color:#111110;">${service}</strong> at <strong style="color:#111110;">${garageName}</strong> has been completed.</p>
      ${dataTable([
        ["Service", service],
        ["Date", formatDate(date)],
        ["Registration", registration],
        ...(jobValue ? [["Job total", `£${jobValue.toFixed(2)}`] as [string, string]] : []),
      ])}
      <p style="margin-top:24px;font-size:14px;color:#444441;">If you were happy with the service, we'd love a review — it helps other drivers find great garages.</p>
      ${emailButton("Leave a review", `${APP_URL}/garages/${garageId}#reviews`)}
      ${safeUrl(googleReviewUrl) ? html`<p style="margin-top:14px;font-size:13px;color:#6b6a66;">Or <a href="${safeUrl(googleReviewUrl)}" style="color:#111110;font-weight:600;">review ${garageName} on Google</a>.</p>` : ""}
    `),
  })
}

export async function sendAppointmentReminder({
  customerEmail,
  customerName,
  garageName,
  garageAddress,
  service,
  date,
  time,
  registration,
}: {
  customerEmail: string
  customerName: string
  garageName: string
  garageAddress: string
  service: string
  date: Date
  time: string
  registration: string
}) {
  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    subject: `Reminder: ${service} at ${garageName} tomorrow`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your appointment is tomorrow</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;">Hi ${customerName}, just a reminder about your upcoming booking.</p>
      ${dataTable([
        ["Service", service],
        ["Date", formatDate(date)],
        ["Time", time],
        ["Registration", registration],
        ["Garage", garageName],
        ["Address", garageAddress],
      ])}
      <p style="margin-top:24px;font-size:14px;color:#444441;">Please arrive a few minutes early. If you need to cancel, please do so via the Fyca app as soon as possible.</p>
    `),
  })
}

export async function sendUpcomingAppointmentReminder({
  customerEmail,
  customerName,
  garageName,
  garageAddress,
  service,
  date,
  time,
  registration,
  hoursUntil,
}: {
  customerEmail: string
  customerName: string
  garageName: string
  garageAddress: string
  service: string
  date: Date
  time: string
  registration: string
  hoursUntil: 12 | 1
}) {
  const timeframe = hoursUntil === 12 ? "in 12 hours" : "in 1 hour"
  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    subject: `Reminder: ${service} at ${garageName} ${timeframe}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your appointment is ${timeframe}</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;">Hi ${customerName}, just a reminder about your upcoming booking.</p>
      ${dataTable([
        ["Service", service],
        ["Date", formatDate(date)],
        ["Time", time],
        ["Registration", registration],
        ["Garage", garageName],
        ["Address", garageAddress],
      ])}
      <p style="margin-top:24px;font-size:14px;color:#444441;">Please arrive a few minutes before your appointment time.</p>
      ${emailButton("Manage booking", `${APP_URL}/bookings`)}
    `),
  })
}

export async function sendBookingCancelledToGarage({
  garageOwnerEmail,
  garageName,
  customerName,
  service,
  date,
  time,
  registration,
}: {
  garageOwnerEmail: string
  garageName: string
  customerName: string
  service: string
  date: Date
  time: string
  registration: string
}) {
  await sendWithRetry({
    from: FROM,
    to: garageOwnerEmail,
    subject: `Booking cancelled — ${service} on ${formatDate(date)}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Booking Cancelled</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;">A customer has cancelled their booking at <strong style="color:#111110;">${garageName}</strong>.</p>
      ${dataTable([
        ["Service", service],
        ["Date", formatDate(date)],
        ["Time", time],
        ["Registration", registration],
        ["Customer", customerName],
      ])}
      <p style="margin-top:24px;font-size:14px;color:#444441;">This slot is now free. No action is needed.</p>
    `),
  })
}

export async function sendMotReminder({
  userId,
  customerEmail,
  customerName,
  registration,
  make,
  model,
  motExpiry,
  daysUntilExpiry,
}: {
  userId: string
  customerEmail: string
  customerName: string
  registration: string
  make: string
  model: string
  motExpiry: Date
  daysUntilExpiry: number
}) {
  const urgency = daysUntilExpiry <= 7 ? "urgent" : daysUntilExpiry <= 14 ? "soon" : "upcoming"
  const urgencyLabel = urgency === "urgent" ? "⚠️ Urgent — " : ""
  const unsub = reminderUnsubscribe(userId)

  if (daysUntilExpiry < 0) {
    const daysAgo = -daysUntilExpiry
    await sendWithRetry({
      from: FROM,
      to: customerEmail,
      headers: unsub.headers,
      subject: `⚠️ MOT expired ${daysAgo} day${daysAgo === 1 ? "" : "s"} ago — ${registration}`,
      html: emailBase(html`
        <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your MOT has expired</h2>
        <p style="color:#6b6a66;font-size:14px;margin:0 0 16px;">Hi ${customerName}, the MOT on your vehicle expired on <strong style="color:#dc2626;">${formatDate(motExpiry)}</strong>. It's illegal to drive without a valid MOT, except to a pre-booked test, and it can affect your insurance. Book a test as soon as you can.</p>
        ${dataTable([
          ["Vehicle", `${make} ${model}`],
          ["Registration", registration],
          ["MOT expired", formatDate(motExpiry)],
        ])}
        <p style="margin-top:24px;">
          <a href="${APP_URL}/garages" style="display:inline-block;background:#111110;color:#ffffff;padding:12px 24px;border-radius:100px;font-size:14px;font-weight:600;text-decoration:none;">Book an MOT on Fyca</a>
        </p>
        <p style="margin-top:16px;font-size:13px;color:#6b6a66;">Already sorted? Update the MOT date in <a href="${APP_URL}/vehicles" style="color:#111110;">My Vehicles</a> and we'll stop reminding you.</p>
      `, unsub.footer),
    })
    return
  }

  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    headers: unsub.headers,
    subject: `${urgencyLabel}MOT due in ${daysUntilExpiry} day${daysUntilExpiry === 1 ? "" : "s"} — ${registration}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your MOT is due soon</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 16px;">Hi ${customerName}, your MOT expires in <strong style="color:${daysUntilExpiry <= 7 ? "#dc2626" : "#111110"};">${daysUntilExpiry} day${daysUntilExpiry === 1 ? "" : "s"}</strong>. Driving without a valid MOT is illegal — book your test now.</p>
      ${dataTable([
        ["Vehicle", `${make} ${model}`],
        ["Registration", registration],
        ["MOT expires", formatDate(motExpiry)],
      ])}
      <p style="margin-top:24px;">
        <a href="${APP_URL}/garages" style="display:inline-block;background:#111110;color:#ffffff;padding:12px 24px;border-radius:100px;font-size:14px;font-weight:600;text-decoration:none;">Find a garage on Fyca</a>
      </p>
      <p style="margin-top:16px;font-size:13px;color:#6b6a66;">You can manage your vehicle reminders in <a href="${APP_URL}/vehicles" style="color:#111110;">My Vehicles</a> on Fyca.</p>
    `, unsub.footer),
  })
}

export async function sendServiceReminder({
  userId,
  customerEmail,
  customerName,
  registration,
  make,
  model,
  nextServiceDue,
  daysUntilService,
}: {
  userId: string
  customerEmail: string
  customerName: string
  registration: string
  make: string
  model: string
  nextServiceDue: Date
  daysUntilService: number
}) {
  const unsub = reminderUnsubscribe(userId)
  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    headers: unsub.headers,
    subject: `Service due in ${daysUntilService} day${daysUntilService === 1 ? "" : "s"} — ${registration}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your service is due soon</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 16px;">Hi ${customerName}, your next service is due in <strong style="color:#111110;">${daysUntilService} day${daysUntilService === 1 ? "" : "s"}</strong>. Regular servicing keeps your car running safely and protects its value.</p>
      ${dataTable([
        ["Vehicle", `${make} ${model}`],
        ["Registration", registration],
        ["Service due", formatDate(nextServiceDue)],
      ])}
      <p style="margin-top:24px;">
        <a href="https://fyca.co.uk/garages" style="display:inline-block;background:#111110;color:#ffffff;padding:12px 24px;border-radius:100px;font-size:14px;font-weight:600;text-decoration:none;">Book a service on Fyca</a>
      </p>
      <p style="margin-top:16px;font-size:13px;color:#6b6a66;">You can manage your vehicle reminders in <a href="${APP_URL}/vehicles" style="color:#111110;">My Vehicles</a> on Fyca.</p>
    `, unsub.footer),
  })
}

export async function sendBookingDeclinedToCustomer({
  customerEmail,
  customerName,
  garageName,
  service,
  date,
  time,
  garageNote,
  suggestedDate,
  suggestedTime,
}: {
  customerEmail: string
  customerName: string
  garageName: string
  service: string
  date: Date
  time: string
  garageNote?: string | null
  suggestedDate?: Date | null
  suggestedTime?: string | null
}) {
  const alternativeBlock = suggestedDate
    ? html`<p style="margin-top:16px;font-size:14px;color:#444441;background:#f4f3ef;padding:12px 16px;border-radius:8px;"><strong>Alternative slot offered:</strong> ${formatDate(suggestedDate)}${suggestedTime ? ` at ${suggestedTime}` : ""}</p>`
    : ""

  const noteBlock = garageNote
    ? html`<p style="margin-top:12px;font-size:14px;color:#444441;"><strong>Reason:</strong> ${multiline(garageNote)}</p>`
    : ""

  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    subject: `Booking update — ${service} at ${garageName}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your booking could not be accepted</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0;">Hi ${customerName}, unfortunately <strong style="color:#111110;">${garageName}</strong> is unable to take your booking for <strong style="color:#111110;">${service}</strong> on <strong style="color:#111110;">${formatDate(date)} at ${time}</strong>.</p>
      ${noteBlock}
      ${alternativeBlock}
      <p style="margin-top:20px;font-size:14px;color:#444441;">You can search for another available garage or try a different date.</p>
    `),
  })
}

/** To the customer when a request passes its time without the garage answering. */
export async function sendBookingExpiredToCustomer({
  customerEmail,
  customerName,
  garageName,
  service,
  date,
  time,
}: {
  customerEmail: string
  customerName: string
  garageName: string
  service: string
  date: Date
  time: string
}) {
  await sendWithRetry({
    from: FROM,
    to: customerEmail,
    subject: `Your booking request wasn't confirmed — ${service} at ${garageName}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">Your request wasn't confirmed in time</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0;">Hi ${customerName}, <strong style="color:#111110;">${garageName}</strong> didn't confirm your request for <strong style="color:#111110;">${service}</strong> on <strong style="color:#111110;">${formatDate(date)} at ${time}</strong> before the appointment time, so it has been closed. Please don't go to the garage for this slot.</p>
      <p style="margin-top:20px;font-size:14px;color:#444441;">You can book another time or try a different garage.</p>
      ${emailButton("Find a garage", `${APP_URL}/garages`)}
    `),
  })
}

// ---------------------------------------------------------------------------
// Garage lifecycle — sign-up and approval
// ---------------------------------------------------------------------------

/** To the garage when an admin approves it: it's now bookable, here's the link. */
export async function sendGarageApproved({
  to,
  garageName,
  garageId,
  trialEndsAt,
}: {
  to: string
  garageName: string
  garageId: string
  trialEndsAt: Date | null
}) {
  const bookingLink = `${APP_URL}/garages/${garageId}`
  await sendWithRetry({
    from: FROM,
    to,
    subject: `${garageName} is live on Fyca`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">You’re live on Fyca</h2>
      <p style="color:#6b6a66;font-size:14px;margin:0 0 4px;"><strong style="color:#111110;">${garageName}</strong> has been approved. Customers can now find you and book online.</p>
      ${dataTable([
        ["Your booking link", bookingLink],
        ...(trialEndsAt ? [["Free trial until", formatDate(trialEndsAt)] as [string, string]] : []),
      ])}
      <p style="margin-top:24px;font-size:14px;color:#444441;">Share your booking link with customers — on your website, social media, or by text. New requests arrive by email and in your dashboard.</p>
      ${emailButton("Open your dashboard", `${APP_URL}/garage-dashboard`)}
    `),
  })
}

/** To Fyca's admin when a new garage signs up, so approval isn't left waiting. */
export async function sendNewGarageToAdmin({
  to,
  garageName,
  city,
  postcode,
  ownerName,
  garageEmail,
  garagePhone,
}: {
  to: string
  garageName: string
  city: string
  postcode: string
  ownerName: string
  garageEmail: string
  garagePhone: string
}) {
  await sendWithRetry({
    from: FROM,
    to,
    subject: `New garage sign-up — ${garageName}, ${city}`,
    html: emailBase(html`
      <h2 style="font-size:22px;font-weight:600;color:#111110;margin:0 0 6px;letter-spacing:-0.02em;">New garage waiting for approval</h2>
      ${dataTable([
        ["Garage", garageName],
        ["Location", `${city}, ${postcode}`],
        ["Owner", ownerName],
        ["Email", garageEmail],
        ["Phone", garagePhone],
      ])}
      ${emailButton("Review in admin", `${APP_URL}/admin/pending`)}
    `),
  })
}
