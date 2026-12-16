import type { NextConfig } from "next";

/**
 * Backend: only the /api routes (database, login, billing).
 * The frontend app forwards every /api/* request here, so browsers never call this server directly.
 */
const nextConfig: NextConfig = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          // customer and money data is never kept in a browser or proxy cache
          { key: "Cache-Control", value: "no-store" },
        ],
      },
    ];
  },
  devIndicators: false,
};

export default nextConfig;
