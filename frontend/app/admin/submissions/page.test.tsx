import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminSubmissionsPage from "./page";
import { failBackgroundRefetch } from "@/lib/testing/failed-refetch";

const mocks = vi.hoisted(() => ({ fetchAdminSubmissions: vi.fn(), assignExaminers: vi.fn() }));

vi.mock("@/lib/admin-api", () => mocks);

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AdminSubmissionsPage />
    </QueryClientProvider>,
  );
  return client;
}

describe("AdminSubmissionsPage refresh failures", () => {
  beforeEach(() => {
    mocks.fetchAdminSubmissions
      .mockReset()
      .mockResolvedValue({ items: [], total: 0, page: 1, limit: 20, totalPages: 1 });
  });

  it("keeps the loaded list when a background refresh fails", async () => {
    const client = renderPage();
    await screen.findByText("No submissions match the current filter.");

    mocks.fetchAdminSubmissions.mockRejectedValue(new Error("offline"));
    await failBackgroundRefetch(client, ["admin", "submissions"]);

    expect(screen.getByText("No submissions match the current filter.")).toBeInTheDocument();
  });

  it("shows the error state when the list never loaded", async () => {
    mocks.fetchAdminSubmissions.mockRejectedValue(new Error("offline"));
    renderPage();
    expect(await screen.findByText(/Failed to load submissions/)).toBeInTheDocument();
  });
});
