import { timingSafeEqual } from "node:crypto"
import { NextResponse } from "next/server"
import { rateLimit } from "./rateLimit"

/**
 * Guard for /api/agent/* - the read-only API used by the FYCA CLI and MCP
 * server (Claude). Same approach as cronAuth.ts:
 *
 * - Fails CLOSED: if AGENT_API_TOKEN isn't set, every request is rejected.
 * - Constant-time comparison, so timing can't leak the token.
 * - Rate limited (shared Upstash limiter), so a leaked token can't be used
 *   to scrape the database quickly.
 *
 * Returns a response to send if the request is NOT allowed, or null if it is.
 */
export async function agentGuard(req: Request): Promise<NextResponse | null> {
  const secret = process.env.AGENT_API_TOKEN
  if (!secret || secret.length < 32) {
    console.error("[agent] AGENT_API_TOKEN missing or shorter than 32 chars - rejecting request")
    return NextResponse.json({ error: "unauthorised" }, { status: 401 })
  }

  const expected = Buffer.from(`Bearer ${secret}`)
  const received = Buffer.from(req.headers.get("authorization") ?? "")
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 })
  }

  if (!(await rateLimit("agent-api", 120, 60_000))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 })
  }
  return null
}

/** YYYY-MM-DD for a date stored as UTC midnight. */
export const ymd = (d: Date) => d.toISOString().slice(0, 10)

export const isYmd = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s)

/** Today's date in UK local time (YYYY-MM-DD). */
export const todayUk = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date())

/** Booking shape returned to agents. Never includes customer phone or email. */
export function toAgentBooking(b: {
  id: string; date: Date; time: string; garageId: string; registration: string; service: string
  status: string; customerName: string | null; createdAt: Date; garageNote: string | null
  isWalkIn: boolean; suggestedDate: Date | null; suggestedTime: string | null
}) {
  return {
    id: b.id,
    date: ymd(b.date),
    time: b.time,
    garageId: b.garageId,
    reg: b.registration,
    job: b.service,
    status: b.status,
    customer: b.customerName ?? null,
    createdAt: b.createdAt.toISOString(),
    garageNote: b.garageNote ?? null,
    isWalkIn: b.isWalkIn,
    suggested: b.suggestedDate ? { date: ymd(b.suggestedDate), time: b.suggestedTime } : null,
  }
}

export const agentBookingSelect = {
  id: true, date: true, time: true, garageId: true, registration: true, service: true, status: true,
  customerName: true, createdAt: true, garageNote: true, isWalkIn: true, suggestedDate: true, suggestedTime: true,
} as const
