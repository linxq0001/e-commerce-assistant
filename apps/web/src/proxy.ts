import { NextResponse, type NextRequest } from "next/server";
import {
  CONTROL_PLANE_TOKEN_COOKIE,
  extractPresentedControlPlaneToken,
  isControlPlaneTokenValid,
  isPublicControlPlanePath,
  sanitizeReturnTo,
} from "@/lib/control-plane-auth";

export function proxy(request: NextRequest) {
  const expectedToken = process.env.CONTROL_PLANE_ACCESS_TOKEN?.trim();
  if (!expectedToken) {
    return NextResponse.next();
  }

  const { pathname, search } = request.nextUrl;
  if (isPublicControlPlanePath(pathname)) {
    return NextResponse.next();
  }

  const presented = extractPresentedControlPlaneToken({
    authorizationHeader: request.headers.get("authorization"),
    customHeader: request.headers.get("x-control-plane-token"),
    cookieToken: request.cookies.get(CONTROL_PLANE_TOKEN_COOKIE)?.value ?? null,
  });

  if (isControlPlaneTokenValid(presented, expectedToken)) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      {
        code: "control_plane_auth_required",
        detail: "云端控制面已启用访问保护，请提供有效的控制面访问令牌。",
      },
      { status: 401 },
    );
  }

  const accept = request.headers.get("accept") ?? "";
  if (accept.includes("text/html")) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    const target = sanitizeReturnTo(`${pathname}${search}`);
    if (target !== "/") {
      loginUrl.searchParams.set("next", target);
    }
    return NextResponse.redirect(loginUrl);
  }

  return new NextResponse(
    "Control plane authentication required. Provide a valid Bearer token or eca_control_token cookie.",
    {
      status: 401,
      headers: { "content-type": "text/plain; charset=utf-8" },
    },
  );
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
