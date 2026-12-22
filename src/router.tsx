import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { routeTree } from "./routeTree.gen";
import { createCspNonce } from "./lib/content-security-policy";

const getSsrOptions = createIsomorphicFn().server(() => ({ nonce: createCspNonce() }));

export const getRouter = () => {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
      },
    },
  });
  const ssr = getSsrOptions();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreloadStaleTime: 0,
    ...(ssr ? { ssr } : {}),
  });

  return router;
};
