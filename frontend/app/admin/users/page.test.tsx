import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminUsersPage from "@/app/admin/users/page";
import { ApiError } from "@/lib/api";
import { failBackgroundRefetch } from "@/lib/testing/failed-refetch";

const mocks = vi.hoisted(() => ({
  fetchAdminUsers: vi.fn(),
  fetchRoleTransitionPreview: vi.fn(),
  updateUserRole: vi.fn(),
  useSession: vi.fn(),
}));

vi.mock("@/hooks/useSession", () => ({
  useSession: mocks.useSession,
}));

vi.mock("@/lib/admin-api", () => ({
  fetchAdminUsers: mocks.fetchAdminUsers,
  fetchRoleTransitionPreview: mocks.fetchRoleTransitionPreview,
  updateUserRole: mocks.updateUserRole,
}));

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <AdminUsersPage />
    </QueryClientProvider>,
  );
  return queryClient;
}

describe("admin role transition review", () => {
  const target = {
    id: "target-1",
    username: "target-examiner",
    email: "target@example.test",
    role: "EXAMINER",
    createdAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
  };
  const replacement = {
    id: "replacement-1",
    username: "replacement-examiner",
    email: "replacement@example.test",
  };
  const preview = {
    user: { ...target, deletedAt: null },
    requestedRole: "STUDENT",
    assignments: [
      {
        id: "assignment-1",
        submissionId: "submission-1",
        slot: 1,
        status: "ASSIGNED",
        createdAt: "2026-01-02T00:00:00.000Z",
        currentExaminer: target,
        scoreCount: 0,
        transferEligible: true,
        candidates: [replacement],
      },
    ],
  };

  beforeEach(() => {
    mocks.fetchAdminUsers.mockReset().mockResolvedValue({
      items: [target],
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    mocks.fetchRoleTransitionPreview.mockReset().mockResolvedValue(preview);
    mocks.updateUserRole.mockReset().mockResolvedValue({
      outcome: "ALREADY_APPLIED",
      user: { ...target, role: "STUDENT", deletedAt: null },
      assignments: [],
    });
    mocks.useSession.mockReturnValue({
      data: {
        id: "admin-1",
        name: "Admin",
        email: "admin@example.test",
        role: "ADMIN",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      isPending: false,
    });
  });

  it("requires every replacement, shows impact, and submits the exact map", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText("target-examiner");
    const selects = screen.getAllByRole("combobox");
    await user.selectOptions(selects[1]!, "STUDENT");

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/Submission submission-1/)).toBeInTheDocument();
    expect(screen.getByText(/Transfer eligible/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Apply role change" }),
    ).toBeDisabled();

    const replacementSelect = screen
      .getAllByRole("combobox")
      .find((element) => element.querySelector(`option[value="${replacement.id}"]`));
    if (!replacementSelect) throw new Error("replacement selector was not rendered");
    await user.selectOptions(replacementSelect, replacement.id);
    const apply = screen.getByRole("button", { name: "Apply role change" });
    expect(apply).toBeEnabled();
    await user.click(apply);

    await waitFor(() =>
      expect(mocks.updateUserRole).toHaveBeenCalledWith(
        target.id,
        "STUDENT",
        { "assignment-1": replacement.id },
      ),
    );
    expect(await screen.findByText("Already applied.")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
  });

  it("shows deactivated accounts and prevents role edits for them", async () => {
    mocks.fetchAdminUsers.mockResolvedValueOnce({
      items: [
        target,
        {
          ...target,
          id: "deactivated-1",
          username: "deactivated-user",
          deletedAt: "2026-01-03T00:00:00.000Z",
        },
      ],
      total: 2,
      page: 1,
      limit: 20,
      totalPages: 1,
    });

    renderPage();

    expect(await screen.findByText("deactivated-user")).toBeInTheDocument();
    expect(screen.getByText("Deactivated")).toBeInTheDocument();
    const roleSelects = screen.getAllByRole("combobox");
    expect(roleSelects[2]).toBeDisabled();
  });

  it("distinguishes an updated role from a rejected stale transition", async () => {
    const user = userEvent.setup();
    mocks.updateUserRole.mockReset().mockResolvedValueOnce({
      outcome: "UPDATED",
      user: { ...target, role: "ADMIN", deletedAt: null },
      assignments: [],
    });

    renderPage();
    await screen.findByText("target-examiner");
    await user.selectOptions(screen.getAllByRole("combobox")[1]!, "ADMIN");
    expect(await screen.findByText("Role updated.")).toBeInTheDocument();

    mocks.updateUserRole.mockRejectedValueOnce(
      new ApiError(
        "The requested reassignment is not the committed account state",
        409,
        undefined,
        "REASSIGNMENT_CONFLICT",
      ),
    );
    await user.selectOptions(screen.getAllByRole("combobox")[1]!, "EXAMINER");
    expect(
      await screen.findByText(
        "The account changed while you were reviewing it. Refresh and try again.",
      ),
    ).toBeInTheDocument();
  });

  it("keeps the user list and chosen replacements when a background refresh fails", async () => {
    const user = userEvent.setup();
    const client = renderPage();
    await screen.findByText("target-examiner");
    await user.selectOptions(screen.getAllByRole("combobox")[1]!, "STUDENT");
    await user.selectOptions(
      await screen.findByLabelText("Replacement for assignment assignment-1"),
      replacement.id,
    );

    mocks.fetchAdminUsers.mockRejectedValue(new Error("offline"));
    mocks.fetchRoleTransitionPreview.mockRejectedValue(new Error("offline"));
    await failBackgroundRefetch(client, ["admin"]);

    expect(screen.getByText("target-examiner")).toBeInTheDocument();
    expect(screen.getByLabelText("Replacement for assignment assignment-1")).toHaveValue(replacement.id);
    expect(screen.getByRole("button", { name: "Apply role change" })).toBeEnabled();
  });

  it("shows the error state when the users never loaded", async () => {
    mocks.fetchAdminUsers.mockReset().mockRejectedValue(new Error("offline"));
    renderPage();
    expect(await screen.findByText("Failed to load users. Please try again.")).toBeInTheDocument();
  });
});
