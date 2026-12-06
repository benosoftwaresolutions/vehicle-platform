import { NextResponse } from "next/server"
import { prisma } from "@/app/lib/prisma"
import { agentGuard, agentBookingSelect, toAgentBooking } from "@/app/lib/agentAuth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Params = { params: Promise<{ id: string }> }

export async function GET(req: Request, { params }: Params) {
  const denied = await agentGuard(req)
  if (denied) return denied

  const { id } = await params
  const booking = await prisma.booking.findUnique({ where: { id }, select: agentBookingSelect })
  if (!booking) return NextResponse.json({ error: "not_found" }, { status: 404 })
  return NextResponse.json(toAgentBooking(booking))
}
