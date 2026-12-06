import { NextResponse } from "next/server"
import { prisma } from "@/app/lib/prisma"
import { agentGuard, ymd } from "@/app/lib/agentAuth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Vehicles with an MOT due in the next 90 days or overdue by up to 90 days.
// Returns the minimum needed for reminder planning: no email or phone.
export async function GET(req: Request) {
  const denied = await agentGuard(req)
  if (denied) return denied

  const now = Date.now()
  const vehicles = await prisma.vehicle.findMany({
    where: { motExpiry: { gte: new Date(now - 90 * 86_400_000), lte: new Date(now + 90 * 86_400_000) } },
    select: { registration: true, motExpiry: true, user: { select: { name: true, reminderEmails: true } } },
    orderBy: { motExpiry: "asc" },
    take: 500,
  })

  return NextResponse.json(
    vehicles.map((v) => ({
      reg: v.registration,
      customer: v.user?.name ?? null,
      motDue: ymd(v.motExpiry!),
      // Reminder emails are sent automatically by /api/cron/mot-reminders at
      // 30, 14 and 7 days out; individual send times aren't stored yet.
      lastReminder: null,
      remindersOptedOut: v.user ? !v.user.reminderEmails : false,
    })),
  )
}
