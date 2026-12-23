import { Suspense, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import ResultPage from "./page";

const mocks = vi.hoisted(() => ({ fetchSubmissionDetail: vi.fn(), fetchAnswerReview: vi.fn() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/useSession", () => ({
  useSession: () => ({
    data: { id: "s1", name: "Casey", email: "c@example.com", role: "STUDENT", createdAt: "2026-01-01T00:00:00Z" },
    isPending: false,
    isError: false,
  }),
}));
vi.mock("@/hooks/useSubmissionStatusPolling", () => ({ useSubmissionStatusPolling: () => undefined }));
vi.mock("@/lib/dashboard-api", () => ({
  fetchSubmissionDetail: mocks.fetchSubmissionDetail,
  fetchAnswerReview: mocks.fetchAnswerReview,
  paySubmission: vi.fn(),
}));
vi.mock("@/components/student/PageShell", () => ({
  PageShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  PageState: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  BackLink: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));

const base = {
  id: "sub-1",
  score: null,
  scoringSystem: "RUBRIC_6",
  testSet: { id: "a", code: "A" },
  rubric: null,
  comments: [],
  createdAt: "2026-10-01T00:00:00Z",
  answers: [],
};

async function renderResult(detail: object | null) {
  if (detail) mocks.fetchSubmissionDetail.mockResolvedValue({ ...base, ...detail });
  const params = Promise.resolve({ submissionId: "sub-1" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <Suspense fallback={null}>
          <ResultPage params={params} />
        </Suspense>
      </QueryClientProvider>,
    );
    await params;
  });
  return client;
}

describe("Result page flag states", () => {
  it("shows Voided with the reason and a free retake action", async () => {
    await renderResult({ status: "VOIDED", voidReason: "Camera off in Part 2", retakeCreditAvailable: true });
    expect(await screen.findByRole("heading", { name: "This test was voided" })).toBeInTheDocument();
    expect(screen.getAllByText("Voided").length).toBeGreaterThan(0);
    expect(screen.getByText("Camera off in Part 2")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Retake for free" })).toHaveAttribute("href", "/dashboard?start=real");
    expect(screen.queryByRole("button", { name: /pay/i })).not.toBeInTheDocument();
  });

  it("hides the retake action once the credit is used", async () => {
    await renderResult({ status: "VOIDED", voidReason: "x", retakeCreditAvailable: false });
    expect(await screen.findByRole("heading", { name: "This test was voided" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Retake for free" })).not.toBeInTheDocument();
  });

  it("asks for no payment while a flag is under review", async () => {
    await renderResult({ status: "FLAG_REVIEW" });
    expect(await screen.findByRole("heading", { name: "We are checking your recording" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pay/i })).not.toBeInTheDocument();
  });

  const answers = [
    { id: "a1", questionId: "q1", questionCategory: "PART_1A", audioUrl: null, durationSeconds: 40, score: null, rubric: null, comments: [] },
  ];

  it.each(["AWAITING_PAYMENT", "PAID", "SCORING", "FLAG_REVIEW", "SCORED", "CERTIFIED", "VOIDED"])(
    "lets the student open a recording at %s",
    async (status) => {
      await renderResult({ status, answers });
      expect(await screen.findByRole("heading", { name: "Your recordings" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Part 1 · Task 1A/ })).toBeInTheDocument();
      expect(document.querySelector("video")).toBeNull();
    },
  );

  it("keeps the page and the open recording when a background refresh fails", async () => {
    mocks.fetchAnswerReview.mockResolvedValue({
      id: "a1", questionCategory: "PART_1A", audioUrl: null, tasks: [], cueCard: null, options: null,
      durationSeconds: 40, videoUrl: "https://r2.test/a1/video",
    });
    const client = await renderResult({ status: "SCORING", answers });
    fireEvent.click(await screen.findByRole("button", { name: /Part 1 · Task 1A/ }));
    await waitFor(() => expect(document.querySelector("video")).not.toBeNull());
    const video = document.querySelector("video");

    mocks.fetchSubmissionDetail.mockRejectedValue(new Error("offline"));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["submissions", "detail", "sub-1"] });
      // Query observers notify React in a later task.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(client.getQueryState(["submissions", "detail", "sub-1"])?.status).toBe("error");

    expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
    expect(document.querySelector("video")).toBe(video);
  });

  it("shows the error screen when the submission never loaded", async () => {
    mocks.fetchSubmissionDetail.mockRejectedValue(new Error("offline"));
    await renderResult(null);
    expect(await screen.findByText("Failed to load submission details.")).toBeInTheDocument();
  });

  it.each(["IN_PROGRESS", "ABANDONED"])("offers no playback at %s", async (status) => {
    await renderResult({ status, answers });
    expect(await screen.findByText(/Part 1 · Task 1A/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Part 1 · Task 1A/ })).not.toBeInTheDocument();
  });
});
