import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/** New application and protocol routes must reach their own handlers. */
export function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  if (pathname === "/") return NextResponse.redirect(new URL("/studio", request.url));
  if (pathname.startsWith("/brand/") || /^\/(icon\.svg|apple-icon\.png)$/.test(pathname)) return NextResponse.next();
  if (pathname === "/" || pathname === "/mcp" || /^\/(studio|research|topics|projects|knowledge|analytics|settings)(\/|$)/.test(pathname) || pathname.startsWith("/api/") || pathname.startsWith("/_next/") || pathname.startsWith("/media/"))
    return NextResponse.next();
  return NextResponse.rewrite(new URL("/", request.url));
}

export const config = {
  matcher: ["/((?!favicon.ico).*)"],
};
