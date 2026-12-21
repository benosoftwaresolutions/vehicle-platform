import { NextResponse } from "next/server"
import { isAuthorizedCron } from "@/app/lib/cronAuth"
import { prisma } from "@/app/lib/prisma"
import { sendBookingExpiredToCustomer } from "@/app/lib/email"
import { appointmentInstant } from "@/app/lib/slots"

export const runtime = "nodejs"
export const maxDuration = 60

/**
 * Pending requests whose appointment time has passed without the garage
 * answering are marked "expired", and the customer is told to rebook.
 * Without this they sit as "Awaiting confirmation" forever.
 *
 * Called every 15 minutes by the GitHub Action alongside send-reminders.
 */
export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 })
  }

  const now = new Date()
  // `date` is UTC midnight of the appointment day; anything up to tomorrow
  // could already be past once the UK time is applied.
  const upTo = new Date(now.getTime() + 24 * 60 * 60 * 1000)

  const candidates = await prisma.booking.findMany({
    where: { status: "pending", date: { lte: upTo } },
  })

  let expired = 0, emailed = 0, failed = 0

  for (const booking of candidates) {
    if (appointmentInstant(booking.date, booking.time) > now) continue

    // Conditional update: if the garage accepts at the same moment, their
    // answer wins and we don't touch it.
    const { count } = await prisma.booking.updateMany({
      where: { id: booking.id, status: "pending" },
      data: { status: "expired" },
    })
    if (count === 0) continue
    expired++

    try {
      const [customer, garage] = await Promise.all([
        booking.clerkId ? prisma.user.findUnique({ where: { clerkId: booking.clerkId } }) : null,
        prisma.garage.findUnique({ where: { id: booking.garageId }, select: { name: true } }),
      ])
      const recipientEmail = customer?.email ?? booking.customerEmail
      const recipientName = customer?.name ?? booking.customerName ?? "there"
      if (!recipientEmail || !garage) continue

      await sendBookingExpiredToCustomer({
        customerEmail: recipientEmail,
        customerName: recipientName,
        garageName: garage.name,
        service: booking.service,
        date: booking.date,
        time: booking.time,
      })
      emailed++
    } catch (err) {
      console.error("[expire-bookings] Email failed", booking.id, err)
      failed++
    }
  }

  return NextResponse.json({ expired, emailed, failed })
}
