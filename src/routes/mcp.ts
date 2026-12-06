import { createFileRoute } from "@tanstack/react-router";

/**
 * Lattice's MCP address, for AI tools on this computer (src/lib/ai/mcp.server.ts). The server
 * code is loaded only when a request comes, so none of it reaches the page.
 */
async function serve({ request }: { request: Request }) {
  const [{ handleMcp }, { getRequestIP }] = await Promise.all([
    import("@/lib/ai/mcp.server"),
    import("@tanstack/react-start/server"),
  ]);
  return handleMcp(request, getRequestIP());
}

export const Route = createFileRoute("/mcp")({
  server: { handlers: { POST: serve, GET: serve, DELETE: serve } },
});
