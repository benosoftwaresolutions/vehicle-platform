import { NextResponse } from "next/server"
import { agentGuard } from "@/app/lib/agentAuth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(req: Request) {
  const denied = await agentGuard(req)
  if (denied) return denied
  return NextResponse.json({ ok: true })
}
