import { NextResponse } from "next/server"
import { prisma } from "@/app/lib/prisma"
import { agentGuard } from "@/app/lib/agentAuth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const denied = await agentGuard(req)
  if (denied) return denied

  const garages = await prisma.garage.findMany({
    select: { id: true, name: true, city: true, services: true, approved: true, subscriptionStatus: true },
    orderBy: { name: "asc" },
  })

  return NextResponse.json(
    garages.map((g) => ({
      id: g.id,
      name: g.name,
      town: g.city,
      services: g.services,
      active: g.approved,
      subscriptionStatus: g.subscriptionStatus,
    })),
  )
}
