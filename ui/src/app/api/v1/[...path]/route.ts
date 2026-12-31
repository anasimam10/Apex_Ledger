import { NextRequest, NextResponse } from "next/server";

const API_BASE = process.env.APEX_API_URL || "http://127.0.0.1:8000";
const SAFE_SEGMENT = /^[a-zA-Z0-9._-]+$/;

async function proxy(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> }
) {
  const { path } = await context.params;
  if (!path.length || path.some((seg) => !SAFE_SEGMENT.test(seg) || seg === "." || seg === "..")) {
    return NextResponse.json(
      { detail: { code: "INVALID_PATH", message: "Invalid API path" } },
      { status: 400 }
    );
  }

  const targetUrl = new URL(`/api/v1/${path.join("/")}`, API_BASE);
  req.nextUrl.searchParams.forEach((value, key) => {
    targetUrl.searchParams.append(key, value);
  });

  const headers = new Headers();
  const cookie = req.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  const contentType = req.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const idemKey = req.headers.get("idempotency-key");
  if (idemKey) headers.set("Idempotency-Key", idemKey);
  const requestedWith = req.headers.get("x-requested-with");
  if (requestedWith) headers.set("X-Requested-With", requestedWith);

  headers.set("X-Apex-Proxy", "1");
  const proto = req.headers.get("x-forwarded-proto") || req.nextUrl.protocol.replace(":", "");
  headers.set("X-Forwarded-Proto", proto);
  const xff = req.headers.get("x-forwarded-for");
  if (xff) headers.set("X-Forwarded-For", xff);

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const body = hasBody ? await req.text() : undefined;

  try {
    const upstream = await fetch(targetUrl.toString(), {
      method: req.method,
      headers,
      body,
      cache: "no-store",
      redirect: "manual",
    });

    const responseText = upstream.status === 204 ? null : await upstream.text();
    const resHeaders = new Headers();
    const upstreamType = upstream.headers.get("content-type") || "application/json";
    resHeaders.set("content-type", upstreamType);
    resHeaders.set("cache-control", "no-store");
    resHeaders.set("x-content-type-options", "nosniff");
    resHeaders.set("x-frame-options", "DENY");
    resHeaders.set("referrer-policy", "no-referrer");

    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) resHeaders.set("retry-after", retryAfter);

    const getSetCookie = (upstream.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
    if (typeof getSetCookie === "function") {
      for (const sc of getSetCookie.call(upstream.headers)) {
        resHeaders.append("set-cookie", sc);
      }
    } else {
      const singleCookie = upstream.headers.get("set-cookie");
      if (singleCookie) resHeaders.append("set-cookie", singleCookie);
    }

    return new NextResponse(responseText, {
      status: upstream.status,
      headers: resHeaders,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Backend API unreachable";
    return NextResponse.json(
      {
        detail: {
          code: "API_UNREACHABLE",
          message: `Cannot reach backend service: ${message}`,
        },
      },
      { status: 502, headers: { "cache-control": "no-store" } }
    );
  }
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxy(req, ctx);
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxy(req, ctx);
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxy(req, ctx);
}

export async function PUT(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxy(req, ctx);
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxy(req, ctx);
}
