import { Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AssignmentReviewPage from "./page";
import { ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { failBackgroundRefetch } from "@/lib/testing/failed-refetch";
import type { AssignmentDetail } from "@/types/examiner";

const mocks = vi.hoisted(() => ({ fetchExaminerAssignmentDetail: vi.fn(), get: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/examiner/assignments/assignment-1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/examiner-api", () => ({
  fetchExaminerAssignmentDetail: mocks.fetchExaminerAssignmentDetail,
  completeExaminerScoring: vi.fn(),
  raiseIntegrityConcern: vi.fn(),
  saveExaminerScore: vi.fn(),
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: { get: mocks.get },
}));
vi.mock("@/components/examiner/VideoReviewer", () => ({ VideoReviewer: () => null }));

const assignment: AssignmentDetail = {
  id: "assignment-1",
  status: "IN_PROGRESS",
  submissionId: "submission-1",
  studentName: "Casey",
  submissionStatus: "SCORING",
  scoringSystem: "RUBRIC_6",
  testSet: null,
  paused: false,
  savedScore: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  answers: [
    {
      id: "answer-1",
      questionId: "question-1",
      questionCategory: "PART_1A",
      deliveryPosition: 1,
      preparationSeconds: 15,
      recordingSeconds: 60,
      audioUrl: null,
      tasks: [],
      cueCard: null,
      options: null,
      durationSeconds: 40,
      technicalFailure: false,
      technicalFailureReason: null,
      videoUrl: null,
    },
  ],
};

async function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const params = Promise.resolve({ assignmentId: "assignment-1" });
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <Suspense fallback="Loading route">
          <AssignmentReviewPage params={params} />
        </Suspense>
      </QueryClientProvider>,
    );
    await params;
  });
  return client;
}

async function writeDraft() {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText("Optional comment"), "Clear and steady");
  await user.selectOptions(screen.getByLabelText("Fluency band"), "4.5");
}

describe("AssignmentReviewPage refresh failures", () => {
  beforeEach(() => {
    mocks.get.mockReset().mockResolvedValue({
      status: "success",
      data: {
        user: { id: "e1", name: "Eve", email: "e@example.test", role: "EXAMINER", createdAt: "2026-01-01T00:00:00.000Z" },
      },
    });
    mocks.fetchExaminerAssignmentDetail.mockReset().mockResolvedValue(assignment);
  });

  it.each([
    ["assignment", queryKeys.examinerAssignment("assignment-1")],
    ["session", queryKeys.session],
  ])("keeps the unsaved score when a background %s refresh fails", async (_name, queryKey) => {
    const client = await renderPage();
    await writeDraft();

    mocks.fetchExaminerAssignmentDetail.mockRejectedValue(new ApiError("Failed to load assignment", 500));
    mocks.get.mockRejectedValue(new TypeError("Failed to fetch"));
    await failBackgroundRefetch(client, queryKey);

    expect(screen.queryByText("Submission unavailable")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Optional comment")).toHaveValue("Clear and steady");
    expect(screen.getByLabelText("Fluency band")).toHaveValue("4.5");
  });

  it.each([
    [403, "Unauthorized"],
    [404, "Assignment not found"],
  ])("closes the page when a refresh says the assignment is no longer theirs (%s)", async (statusCode, message) => {
    const client = await renderPage();
    await screen.findByLabelText("Optional comment");

    mocks.fetchExaminerAssignmentDetail.mockRejectedValue(new ApiError(message, statusCode));
    await failBackgroundRefetch(client, queryKeys.examinerAssignment("assignment-1"));

    expect(screen.getByRole("heading", { name: "Submission unavailable" })).toBeInTheDocument();
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it("shows the error screen when the assignment never loaded", async () => {
    mocks.fetchExaminerAssignmentDetail.mockRejectedValue(new Error("offline"));
    await renderPage();
    expect(await screen.findByRole("heading", { name: "Submission unavailable" })).toBeInTheDocument();
    expect(screen.getByText("offline")).toBeInTheDocument();
  });
});
