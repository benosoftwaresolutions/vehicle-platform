import { NextResponse } from "next/server"
import { agentGuard } from "@/app/lib/agentAuth"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

// Actions (sending reminders, nudging garages) are deliberately switched off
// while the agent API is read-only. Enable them one at a time, each with its
// own validation, rate limit and audit log.
export async function POST(req: Request) {
  const denied = await agentGuard(req)
  if (denied) return denied
  return NextResponse.json({ error: "actions_disabled", message: "Agent actions are not enabled yet" }, { status: 403 })
}
