import { NextResponse } from "next/server"
import { prisma } from "@/app/lib/prisma"
import { getAvailableSlots } from "@/app/lib/slots"
import { agentGuard, isYmd, todayUk } from "@/app/lib/agentAuth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Params = { params: Promise<{ id: string }> }

// GET /api/agent/garages/:id/availability?date=YYYY-MM-DD
// Without a date, returns the next 7 days. Reuses the same slot logic as
// public booking, so the agent sees exactly what customers can book.
export async function GET(req: Request, { params }: Params) {
  const denied = await agentGuard(req)
  if (denied) return denied

  const { id } = await params
  const date = new URL(req.url).searchParams.get("date")
  if (date && !isYmd(date)) return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 })

  const garage = await prisma.garage.findUnique({ where: { id }, select: { id: true } })
  if (!garage) return NextResponse.json({ error: "not_found" }, { status: 404 })

  const start = new Date(`${date ?? todayUk()}T00:00:00Z`)
  const days = date ? [date] : Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10))

  const result: Record<string, string[]> = {}
  for (const d of days) {
    const a = await getAvailableSlots(id, d)
    result[d] = a.open ? a.slots : []
  }
  return NextResponse.json(result)
}
