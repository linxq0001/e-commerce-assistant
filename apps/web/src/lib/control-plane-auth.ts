export const CONTROL_PLANE_TOKEN_COOKIE = "eca_control_token";

const PUBLIC_PATHS = [
  "/login",
  "/api/control-plane/session",
  "/stores/shein-callback",
  "/stores/openapi/callback",
  "/api/control-plane/health",
];

const PUBLIC_PATH_PATTERNS = [
  /^\/api\/stores\/[^/]+\/openapi\/exchange-token$/,
];

export function isPublicControlPlanePath(pathname: string): boolean {
  if (
    pathname.startsWith("/_next/")
    || pathname === "/favicon.ico"
    || pathname === "/robots.txt"
  ) {
    return true;
  }
  if (PUBLIC_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return true;
  }
  return PUBLIC_PATH_PATTERNS.some((pattern) => pattern.test(pathname));
}

export function sanitizeReturnTo(raw?: string | null): string {
  const value = raw?.trim();
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/login")) {
    return "/";
  }
  return value;
}

export function extractPresentedControlPlaneToken(options: {
  authorizationHeader?: string | null;
  customHeader?: string | null;
  cookieToken?: string | null;
}): string | null {
  const auth = options.authorizationHeader?.trim();
  if (auth?.startsWith("Bearer ")) {
    const token = auth.slice("Bearer ".length).trim();
    if (token) return token;
  }
  const custom = options.customHeader?.trim();
  if (custom) return custom;
  const cookie = options.cookieToken?.trim();
  if (cookie) return cookie;
  return null;
}

export function isControlPlaneTokenValid(
  presented: string | null,
  expected: string,
): boolean {
  if (!presented || !expected || presented.length !== expected.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= presented.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}
