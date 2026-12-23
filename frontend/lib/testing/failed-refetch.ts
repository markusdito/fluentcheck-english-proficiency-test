import { act } from "@testing-library/react";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { expect } from "vitest";

/** Refetches loaded queries whose mocked request now rejects, as a reconnect would. */
export async function failBackgroundRefetch(client: QueryClient, queryKey: QueryKey) {
  await act(async () => {
    await client.refetchQueries({ queryKey });
    // Query observers notify React in a later task.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const queries = client.getQueryCache().findAll({ queryKey, type: "active" });
  expect(queries.length).toBeGreaterThan(0);
  for (const query of queries) {
    expect(query.state.status).toBe("error");
    expect(query.state.data).toBeDefined();
  }
}
