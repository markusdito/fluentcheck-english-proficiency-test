import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DashboardPage from "@/app/dashboard/page";
import { failBackgroundRefetch } from "@/lib/testing/failed-refetch";

const mocks = vi.hoisted(() => ({
  user: null as null | {
    id: string;
    name: string;
    email: string;
    role: "STUDENT" | "EXAMINER" | "ADMIN";
    createdAt: string;
  },
  sessionError: null as Error | null,
  replace: vi.fn(),
  fetchDashboardStats: vi.fn(),
  fetchExaminerAssignments: vi.fn(),
  permissionModalOpen: false,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace, push: vi.fn() }),
}));

vi.mock("@/hooks/useSession", () => ({
  useSession: () => ({
    data: mocks.user,
    error: mocks.sessionError,
    isPending: false,
    isError: mocks.sessionError !== null,
    isLoadingError: mocks.sessionError !== null && mocks.user === null,
  }),
}));

vi.mock("@/lib/dashboard-api", () => ({
  DASHBOARD_PAGE_SIZE: 10,
  fetchDashboardStats: mocks.fetchDashboardStats,
}));

vi.mock("@/lib/examiner-api", () => ({
  fetchExaminerAssignments: mocks.fetchExaminerAssignments,
}));

vi.mock("@/components/layout/Header", () => ({
  Header: ({ children }: { children?: ReactNode }) => <header>{children}</header>,
}));
vi.mock("@/components/layout/AccountMenu", () => ({
  AccountMenu: () => null,
}));
vi.mock("@/components/hardware/CameraMicPermissionModal", () => ({
  CameraMicPermissionModal: ({ open }: { open: boolean }) => {
    mocks.permissionModalOpen = open;
    return null;
  },
}));
vi.mock("@/components/examiner/ExaminerDashboard", () => ({
  ExaminerDashboard: () => <div>examiner dashboard</div>,
}));
vi.mock("@/components/results/ScaleAwareScoreDisplay", () => ({
  ScaleAwareScoreDisplay: () => null,
}));

function renderDashboard() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const ui = (
    <QueryClientProvider client={client}>
      <DashboardPage />
    </QueryClientProvider>
  );
  return { ...render(ui), client, ui };
}

const baseUser = {
  id: "user-1",
  name: "Casey",
  email: "casey@example.com",
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("Dashboard request gating", () => {
  beforeEach(() => {
    mocks.sessionError = null;
    mocks.replace.mockReset();
    mocks.fetchDashboardStats.mockReset().mockResolvedValue({
      totalTests: 0,
      bestScore: null,
      submissions: [],
      pagination: { limit: 10, hasMore: false, nextCursor: null },
    });
    mocks.fetchExaminerAssignments.mockReset().mockResolvedValue([]);
  });

  it("requests only student data for students", async () => {
    mocks.user = { ...baseUser, role: "STUDENT" };
    renderDashboard();

    await waitFor(() =>
      expect(mocks.fetchDashboardStats).toHaveBeenCalledTimes(1),
    );
    expect(mocks.fetchDashboardStats).toHaveBeenCalledWith(
      { limit: 10 },
      expect.any(AbortSignal),
    );
    expect(mocks.fetchExaminerAssignments).not.toHaveBeenCalled();
  });

  it("traverses history pages with cursors and can return to the prior page", async () => {
    mocks.user = { ...baseUser, role: "STUDENT" };
    mocks.fetchDashboardStats
      .mockReset()
      .mockResolvedValueOnce({
        totalTests: 2,
        bestScore: null,
        submissions: [
          {
            id: "submission-1",
            status: "SCORED",
            score: "5.00",
            scoringSystem: "RUBRIC_6",
            createdAt: "2026-01-02T00:00:00.000Z",
          },
        ],
        pagination: { limit: 10, hasMore: true, nextCursor: "cursor-1" },
      })
      .mockResolvedValueOnce({
        totalTests: 2,
        bestScore: null,
        submissions: [
          {
            id: "submission-2",
            status: "SCORED",
            score: "4.50",
            scoringSystem: "RUBRIC_6",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        pagination: { limit: 10, hasMore: false, nextCursor: null },
      });

    renderDashboard();
    fireEvent.click(await screen.findByRole("tab", { name: "Results" }));
    await screen.findByRole("link", { name: /Jan 2, 2026/i });
    fireEvent.click(await screen.findByRole("button", { name: "Next history page" }));

    await waitFor(() =>
      expect(mocks.fetchDashboardStats).toHaveBeenCalledTimes(2),
    );
    expect(mocks.fetchDashboardStats.mock.calls[1][0]).toEqual({
      limit: 10,
      cursor: "cursor-1",
    });
    await screen.findByRole("link", { name: /Jan 1, 2026/i });

    fireEvent.click(screen.getByRole("button", { name: "Previous history page" }));
    await waitFor(() =>
      expect(mocks.fetchDashboardStats).toHaveBeenCalledTimes(3),
    );
    expect(mocks.fetchDashboardStats.mock.calls[2][0]).toEqual({ limit: 10 });
  });

  it("starts a new assessment while earlier submissions are in payment or scoring", async () => {
    mocks.user = { ...baseUser, role: "STUDENT" };
    mocks.permissionModalOpen = false;
    mocks.fetchDashboardStats.mockReset().mockResolvedValue({
      totalTests: 3,
      bestScore: null,
      submissions: ["AWAITING_PAYMENT", "PAID", "SCORING"].map((status, i) => ({
        id: `submission-${i}`,
        status,
        score: null,
        scoringSystem: "RUBRIC_6",
        createdAt: `2026-01-0${i + 1}T00:00:00.000Z`,
      })),
      pagination: { limit: 10, hasMore: false, nextCursor: null },
    });

    renderDashboard();
    const start = await screen.findByRole("button", { name: "Start speaking test" });
    expect(start).toBeEnabled();
    fireEvent.click(start);
    // Returning student (3 real tests): no practice prompt.
    expect(screen.queryByRole("dialog", { name: "Practise first?" })).toBeNull();

    await waitFor(() => expect(mocks.permissionModalOpen).toBe(true));
    expect(screen.queryByText(/still being reviewed/i)).toBeNull();
  });

  it("greets a first-time student with the tutorial and remembers dismissal", async () => {
    mocks.user = { ...baseUser, role: "STUDENT" };
    // Node 26 exposes an undefined native localStorage that shadows jsdom's.
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });

    const { unmount } = renderDashboard();
    expect(await screen.findByRole("dialog", { name: "The test in one sitting" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("dialog", { name: "Listen to the question" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    unmount();

    renderDashboard();
    await screen.findByRole("button", { name: "Start speaking test" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "How it works" }));
    expect(await screen.findByRole("dialog", { name: "The test in one sitting" })).toBeInTheDocument();
  });

  it("asks practice or real test after Start, then opens the hardware check", async () => {
    mocks.user = { ...baseUser, role: "STUDENT" };
    mocks.permissionModalOpen = false;
    vi.stubGlobal("localStorage", { getItem: () => "1", setItem: () => {} });

    renderDashboard();
    fireEvent.click(await screen.findByRole("button", { name: "Start speaking test" }));
    expect(await screen.findByRole("dialog", { name: "Practise first?" })).toBeInTheDocument();
    expect(mocks.permissionModalOpen).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /Practice test/ }));
    await waitFor(() => expect(mocks.permissionModalOpen).toBe(true));
  });

  it("opens consent + system check for the real test when arriving from practice", async () => {
    mocks.user = { ...baseUser, role: "STUDENT" };
    mocks.permissionModalOpen = false;
    vi.stubGlobal("localStorage", { getItem: () => "1", setItem: () => {} });
    window.history.replaceState(null, "", "/dashboard?start=real");

    renderDashboard();
    await waitFor(() => expect(mocks.permissionModalOpen).toBe(true));
    expect(mocks.replace).toHaveBeenCalledWith("/dashboard");
    window.history.replaceState(null, "", "/");
  });

  it("requests only assignment data for examiners", async () => {
    mocks.user = { ...baseUser, role: "EXAMINER" };
    renderDashboard();

    await waitFor(() =>
      expect(mocks.fetchExaminerAssignments).toHaveBeenCalledTimes(1),
    );
    expect(mocks.fetchDashboardStats).not.toHaveBeenCalled();
  });

  it("redirects admins without requesting either dashboard endpoint", async () => {
    mocks.user = { ...baseUser, role: "ADMIN" };
    renderDashboard();

    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/admin"));
    expect(mocks.fetchDashboardStats).not.toHaveBeenCalled();
    expect(mocks.fetchExaminerAssignments).not.toHaveBeenCalled();
  });

  it("keeps the student dashboard when a background refresh fails", async () => {
    mocks.user = { ...baseUser, role: "STUDENT" };
    const { client, rerender, ui } = renderDashboard();
    await screen.findByRole("tab", { name: "Results" });

    mocks.fetchDashboardStats.mockRejectedValue(new Error("offline"));
    await failBackgroundRefetch(client, ["dashboard"]);
    mocks.sessionError = new Error("offline");
    rerender(<div key="session-refresh">{ui}</div>);

    expect(await screen.findByRole("tab", { name: "Results" })).toBeInTheDocument();
    expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
  });

  it("keeps the examiner dashboard when a background refresh fails", async () => {
    mocks.user = { ...baseUser, role: "EXAMINER" };
    const { client } = renderDashboard();
    await screen.findByText("examiner dashboard");

    mocks.fetchExaminerAssignments.mockRejectedValue(new Error("offline"));
    await failBackgroundRefetch(client, ["assignments", "examiner"]);

    expect(screen.getByText("examiner dashboard")).toBeInTheDocument();
  });

  it.each(["STUDENT", "EXAMINER"] as const)("shows the error screen when the first load fails for %s", async (role) => {
    mocks.user = { ...baseUser, role };
    mocks.fetchDashboardStats.mockReset().mockRejectedValue(new Error("offline"));
    mocks.fetchExaminerAssignments.mockReset().mockRejectedValue(new Error("offline"));
    renderDashboard();
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
  });

  it("shows the error screen when the session never loaded", async () => {
    mocks.user = null;
    mocks.sessionError = new Error("offline");
    renderDashboard();
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
  });
});
