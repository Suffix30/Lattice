import { createRouter } from "@tanstack/react-router";
import { getGlobalStartContext } from "@tanstack/react-start";
import { AppErrorComponent } from "@/lib/error-component";
import { routeTree } from "./routeTree.gen";

/** On the server, this response's script nonce (see `headers` in src/start.ts). */
function nonce(): string | undefined {
  if (typeof window !== "undefined") return undefined;
  try {
    const n = (getGlobalStartContext() as { nonce?: unknown } | undefined)?.nonce;
    return typeof n === "string" ? n : undefined;
  } catch {
    return undefined;
  }
}

export function getRouter() {
  const n = nonce();
  return createRouter({
    routeTree,
    defaultErrorComponent: AppErrorComponent,
    // The page reads it back from the <meta property="csp-nonce"> the head carries.
    ...(n ? { ssr: { nonce: n } } : {}),
  });
}
