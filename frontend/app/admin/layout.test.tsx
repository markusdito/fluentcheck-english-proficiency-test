import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminLayout from "./layout";
import { queryKeys } from "@/lib/query-keys";
import { failBackgroundRefetch } from "@/lib/testing/failed-refetch";

const mocks = vi.hoisted(() => ({ get: vi.fn(), router: { push: vi.fn(), replace: vi.fn() } }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/admin/questions",
  useRouter: () => mocks.router,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: { get: mocks.get },
}));

function renderLayout() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AdminLayout>
        <input aria-label="Draft" />
      </AdminLayout>
    </QueryClientProvider>,
  );
  return client;
}

describe("AdminLayout session failures", () => {
  beforeEach(() => {
    mocks.router.replace.mockReset();
    mocks.get.mockReset().mockResolvedValue({
      status: "success",
      data: {
        user: { id: "a1", name: "Ada", email: "a@example.test", role: "ADMIN", createdAt: "2026-01-01T00:00:00.000Z" },
      },
    });
  });

  it("stays on the page with unsaved edits when a background session refresh fails", async () => {
    const client = renderLayout();
    await userEvent.setup().type(await screen.findByLabelText("Draft"), "half an edit");

    mocks.get.mockRejectedValue(new TypeError("Failed to fetch"));
    await failBackgroundRefetch(client, queryKeys.session);

    expect(mocks.router.replace).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Draft")).toHaveValue("half an edit");
  });

  it("sends the admin to the dashboard when the session never loaded", async () => {
    mocks.get.mockRejectedValue(new TypeError("Failed to fetch"));
    renderLayout();
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith("/dashboard"));
    expect(screen.queryByLabelText("Draft")).not.toBeInTheDocument();
  });
});
