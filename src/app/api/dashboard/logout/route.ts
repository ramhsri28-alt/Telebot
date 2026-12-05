import { NextResponse } from "next/server";

import { SESSION_COOKIE } from "@/core/dashboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Clears the session cookie. Safe to call without one; never reports an error. */
export async function POST(request: Request) {
  const response = NextResponse.redirect(new URL("/login", request.url), 303);
  response.cookies.set({
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  response.headers.set("cache-control", "no-store");
  return response;
}
