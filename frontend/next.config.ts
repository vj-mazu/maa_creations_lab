import type { NextConfig } from "next";

/**
 * Frontend: the screens only. Every /api/* request is forwarded to the backend
 * (BACKEND_URL), so the browser only ever talks to this site: the login cookie
 * stays on this domain and no CORS setup is needed.
 */
const BACKEND_URL = (process.env.BACKEND_URL || "").replace(/\/+$/, "");
if (!BACKEND_URL && process.env.VERCEL) {
  throw new Error("BACKEND_URL is not set. Set it to the backend address, e.g. https://your-backend.onrender.com");
}
const backend = BACKEND_URL || "http://localhost:3006";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // Let phones/tablets on the shop network open the dev server (http://<pc-ip>:3005)
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "172.*.*.*"],
  partialPrefetching: true,
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${backend}/api/:path*` }];
  },
  async headers() {
    const secure = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      { key: "Referrer-Policy", value: "same-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ];
    return [
      { source: "/:path*", headers: secure },
      // customer and money data is never kept in a browser or proxy cache
      { source: "/api/:path*", headers: [{ key: "Cache-Control", value: "no-store" }] },
    ];
  },
  // The idle "N" badge would cover the phone's bottom tab bar (errors still show)
  devIndicators: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
