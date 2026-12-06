import { NextResponse } from "next/server"
import { prisma } from "@/app/lib/prisma"
import { agentGuard, agentBookingSelect, isYmd, toAgentBooking } from "@/app/lib/agentAuth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const STATUSES = ["pending", "confirmed", "declined", "completed", "declined_by_customer"]

// GET /api/agent/bookings?date=YYYY-MM-DD&status=pending&garageId=...
export async function GET(req: Request) {
  const denied = await agentGuard(req)
  if (denied) return denied

  const q = new URL(req.url).searchParams
  const date = q.get("date")
  const status = q.get("status")
  const garageId = q.get("garageId")

  if (date && !isYmd(date)) return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 })
  if (status && !STATUSES.includes(status)) return NextResponse.json({ error: `status must be one of ${STATUSES.join(", ")}` }, { status: 400 })

  // Bookings are stored as UTC midnight for the calendar day
  const dayStart = date ? new Date(`${date}T00:00:00Z`) : undefined
  const bookings = await prisma.booking.findMany({
    where: {
      ...(dayStart ? { date: { gte: dayStart, lt: new Date(dayStart.getTime() + 86_400_000) } } : {}),
      ...(status ? { status } : {}),
      ...(garageId ? { garageId } : {}),
    },
    select: agentBookingSelect,
    orderBy: [{ date: "asc" }, { time: "asc" }],
    take: 200,
  })

  return NextResponse.json(bookings.map(toAgentBooking))
}
