import { NextResponse } from "next/server"
import { isAuthorizedCron } from "@/app/lib/cronAuth"
import { prisma } from "@/app/lib/prisma"
import { sendMotReminder, sendServiceReminder } from "@/app/lib/email"

export const runtime = "nodejs"
export const maxDuration = 60

// Reminder stages, in days before the due date. 0 = MOT overdue (one nudge).
const STAGES = [30, 14, 7]
const OVERDUE_STAGE = 0
// Stop chasing an expired MOT after this many days
const OVERDUE_WINDOW_DAYS = 30

const DAY_MS = 1000 * 60 * 60 * 24

function daysBetween(from: Date, to: Date) {
  return Math.round((to.getTime() - from.getTime()) / DAY_MS)
}

/**
 * Which reminder should a vehicle have had by now?
 *
 * Works on "due and not yet sent" rather than "is today exactly 30/14/7 days
 * out". If the cron misses a day (failed deploy, outage), the next run still
 * sends the reminder instead of skipping it for good. Only the most recent
 * stage is sent, so a catch-up run never sends a burst of stale emails.
 */
function dueStage(days: number, allowOverdue: boolean): number | null {
  if (days < 0) {
    return allowOverdue && days >= -OVERDUE_WINDOW_DAYS ? OVERDUE_STAGE : null
  }
  const reached = STAGES.filter(s => days <= s)
  return reached.length ? Math.min(...reached) : null
}

/** Stages count down (30 → 14 → 7 → 0), so a lower or equal stage already sent for this due date means nothing new is due. */
function alreadySent(dueDate: Date, sentFor: Date | null, sentStage: number | null, stage: number) {
  return sentFor !== null && sentStage !== null && sentFor.getTime() === dueDate.getTime() && sentStage <= stage
}

export async function GET(req: Request) {
  if (!isAuthorizedCron(req)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 })
  }

  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)

  const maxDate = new Date(today.getTime() + 31 * DAY_MS)
  const overdueFrom = new Date(today.getTime() - OVERDUE_WINDOW_DAYS * DAY_MS)

  const vehicles = await prisma.vehicle.findMany({
    where: {
      OR: [
        { motExpiry: { gte: overdueFrom, lte: maxDate } },
        { nextServiceDue: { gte: today, lte: maxDate } },
      ],
      // Respect the unsubscribe link in previous reminders
      user: { reminderEmails: true },
    },
    include: {
      user: { select: { id: true, email: true, name: true } },
    },
  })

  let motSent = 0, serviceSent = 0, failed = 0

  // One at a time: keeps us inside Resend's rate limit as volumes grow.
  for (const vehicle of vehicles) {
    const { user, motExpiry, nextServiceDue, registration, make, model } = vehicle
    if (!user?.email) continue
    const customerName = user.name ?? "there"

    if (motExpiry) {
      const days = daysBetween(today, motExpiry)
      const stage = dueStage(days, true)
      if (stage !== null && !alreadySent(motExpiry, vehicle.motReminderFor, vehicle.motReminderStage, stage)) {
        try {
          await sendMotReminder({
            userId: user.id,
            customerEmail: user.email,
            customerName,
            registration,
            make,
            model,
            motExpiry,
            daysUntilExpiry: days,
          })
          // Record only after a successful send, so a failure is retried tomorrow
          await prisma.vehicle.update({
            where: { id: vehicle.id },
            data: { motReminderFor: motExpiry, motReminderStage: stage },
          })
          motSent++
        } catch (err) {
          console.error("[mot-reminders] MOT reminder failed", vehicle.id, err)
          failed++
        }
      }
    }

    if (nextServiceDue) {
      const days = daysBetween(today, nextServiceDue)
      const stage = dueStage(days, false)
      if (stage !== null && !alreadySent(nextServiceDue, vehicle.serviceReminderFor, vehicle.serviceReminderStage, stage)) {
        try {
          await sendServiceReminder({
            userId: user.id,
            customerEmail: user.email,
            customerName,
            registration,
            make,
            model,
            nextServiceDue,
            daysUntilService: days,
          })
          await prisma.vehicle.update({
            where: { id: vehicle.id },
            data: { serviceReminderFor: nextServiceDue, serviceReminderStage: stage },
          })
          serviceSent++
        } catch (err) {
          console.error("[mot-reminders] Service reminder failed", vehicle.id, err)
          failed++
        }
      }
    }
  }

  return NextResponse.json({ motSent, serviceSent, failed })
}
