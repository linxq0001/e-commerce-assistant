import { NextResponse, type NextRequest } from "next/server";
import {
  CONTROL_PLANE_TOKEN_COOKIE,
  isControlPlaneTokenValid,
  sanitizeReturnTo,
} from "@/lib/control-plane-auth";

const THIRTY_DAYS_SECONDS = 60 * 60 * 24 * 30;

export async function POST(request: NextRequest) {
  const expectedToken = process.env.CONTROL_PLANE_ACCESS_TOKEN?.trim();
  const body = (await request.json().catch(() => null)) as {
    token?: unknown;
    next?: unknown;
  } | null;

  const presented = typeof body?.token === "string" ? body.token.trim() : "";
  const redirectTo = sanitizeReturnTo(typeof body?.next === "string" ? body.next : "/");

  if (!expectedToken) {
    return NextResponse.json({ ok: true, redirectTo });
  }

  if (!isControlPlaneTokenValid(presented, expectedToken)) {
    return NextResponse.json(
      { detail: "访问令牌无效，请检查后重试。" },
      { status: 401 },
    );
  }

  const response = NextResponse.json({ ok: true, redirectTo });
  const isHttps =
    request.nextUrl.protocol === "https:"
    || request.headers.get("x-forwarded-proto") === "https";

  response.cookies.set(CONTROL_PLANE_TOKEN_COOKIE, presented, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttps,
    path: "/",
    maxAge: THIRTY_DAYS_SECONDS,
  });

  return response;
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.delete(CONTROL_PLANE_TOKEN_COOKIE);
  return response;
}
