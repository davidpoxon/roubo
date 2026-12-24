import {
  render,
  renderHook,
  type RenderOptions,
  type RenderHookOptions,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";

export function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

/** A client that sends a failed read again, as the client of the app does, but at once. */
export function makeRetryingQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: 1, retryDelay: 0 } },
  });
}

function createWrapper(queryClient?: QueryClient) {
  const client = queryClient ?? makeQueryClient();
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

export function renderWithProviders(
  ui: ReactElement,
  options?: RenderOptions & { queryClient?: QueryClient },
) {
  const { queryClient, ...renderOptions } = options ?? {};
  return render(ui, { wrapper: createWrapper(queryClient), ...renderOptions });
}

export function renderHookWithProviders<TResult, TProps>(
  hook: (props: TProps) => TResult,
  options?: RenderHookOptions<TProps> & { queryClient?: QueryClient },
) {
  const { queryClient, ...hookOptions } = options ?? {};
  return renderHook(hook, { wrapper: createWrapper(queryClient), ...hookOptions });
}
