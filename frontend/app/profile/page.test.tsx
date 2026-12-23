import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProfilePage from "./page";
import { queryKeys } from "@/lib/query-keys";
import { failBackgroundRefetch } from "@/lib/testing/failed-refetch";

const mocks = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/profile",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: { get: mocks.get },
}));
vi.mock("@/lib/dashboard-api", () => ({
  DASHBOARD_PAGE_SIZE: 10,
  fetchDashboardStats: vi.fn(() => new Promise(() => {})),
}));

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ProfilePage />
    </QueryClientProvider>,
  );
  return client;
}

describe("ProfilePage session failures", () => {
  beforeEach(() => {
    mocks.get.mockReset().mockResolvedValue({
      status: "success",
      data: {
        user: { id: "s1-abcdefgh", name: "Casey", email: "c@example.test", role: "STUDENT", createdAt: "2026-01-01T00:00:00.000Z" },
      },
    });
  });

  it("keeps unsaved identity details when a background refresh fails", async () => {
    const client = renderPage();
    await userEvent.setup().type(await screen.findByLabelText("Student ID"), "12345");

    mocks.get.mockRejectedValue(new TypeError("Failed to fetch"));
    await failBackgroundRefetch(client, queryKeys.session);

    expect(screen.getByLabelText("Student ID")).toHaveValue("12345");
  });

  it("shows the error screen when the session never loaded", async () => {
    mocks.get.mockRejectedValue(new TypeError("Failed to fetch"));
    renderPage();
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
  });
});
