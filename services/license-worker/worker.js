import policy from "./policy.mjs";
import latest from "./latest.mjs";
import { LANDING_HTML } from "./landing.mjs";
import { DOWNLOADS } from "./downloads.mjs";

const POLICY_BODY = JSON.stringify(policy);
const LATEST_BODY = JSON.stringify(latest);

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "content-type, range",
};

async function handleDownload(request, filename) {
  const entry = DOWNLOADS[filename];
  if (!entry) {
    return new Response(JSON.stringify({ error: "File Not Found" }), {
      status: 404,
      headers: {
        ...CORS_HEADERS,
        "content-type": "application/json; charset=utf-8",
      },
    });
  }

  const upstreamUrl = `https://drive.usercontent.google.com/download?id=${entry.id}&export=download&confirm=t`;
  const reqHeaders = new Headers({
    "user-agent": "Mozilla/5.0 (compatible; RustShell-Edge/1.0)",
  });
  const range = request.headers.get("range");
  if (range) {
    reqHeaders.set("range", range);
  }

  const upstream = await fetch(upstreamUrl, {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    headers: reqHeaders,
    redirect: "follow",
    cf: {
      cacheEverything: true,
      cacheTtl: 86400,
    },
  });

  if (!upstream.ok && upstream.status !== 206) {
    return new Response(
      JSON.stringify({
        error: "Upstream download failed",
        status: upstream.status,
      }),
      {
        status: 502,
        headers: {
          ...CORS_HEADERS,
          "content-type": "application/json; charset=utf-8",
        },
      }
    );
  }

  const headers = new Headers(CORS_HEADERS);
  headers.set("content-type", entry.contentType);
  headers.set(
    "content-disposition",
    `attachment; filename="${filename}"`
  );
  headers.set("cache-control", "public, max-age=86400");
  const contentLength = upstream.headers.get("content-length");
  if (contentLength) {
    headers.set("content-length", contentLength);
  } else if (!range && entry.size) {
    headers.set("content-length", String(entry.size));
  }
  const contentRange = upstream.headers.get("content-range");
  if (contentRange) {
    headers.set("content-range", contentRange);
  }
  headers.set("accept-ranges", "bytes");

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers,
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname.startsWith("/dl/")) {
      const filename = decodeURIComponent(url.pathname.slice(4));
      return handleDownload(request, filename);
    }

    if (url.pathname === "/policy.json") {
      return new Response(POLICY_BODY, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=300",
        },
      });
    }

    if (url.pathname === "/updates/latest.json") {
      return new Response(LATEST_BODY, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=120",
        },
      });
    }

    if (url.pathname === "/health") {
      return new Response(
        JSON.stringify({ ok: true, service: "rustshell-license" }),
        {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          },
        }
      );
    }

    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(LANDING_HTML, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "public, max-age=300",
        },
      });
    }

    return new Response(JSON.stringify({ error: "Not Found" }), {
      status: 404,
      headers: {
        ...CORS_HEADERS,
        "content-type": "application/json; charset=utf-8",
      },
    });
  },
};
