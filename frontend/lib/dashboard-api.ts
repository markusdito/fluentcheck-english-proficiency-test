import { api } from "./api";
import type {
  RubricBreakdown,
  ScoringSystem,
} from "@/types/scoring";
import type { CueCard, DeliveredOption, TestSetRef } from "@/types/test";

export const DASHBOARD_PAGE_SIZE = 10;

export interface SubmissionSummary {
  id: string;
  status: string;
  score: string | null;
  scoringSystem: ScoringSystem;
  testSet: TestSetRef | null;
  createdAt: string;
}

export interface ScaleAwareScore {
  value: number;
  scoringSystem: ScoringSystem;
}

export interface DashboardPageParams {
  limit?: number;
  cursor?: string;
}

export interface DashboardPagination {
  limit: number;
  hasMore: boolean;
  nextCursor: string | null;
}

export interface DashboardStats {
  totalTests: number;
  /** An unused free retake credit from a voided Submission. Absent on older backends. */
  retakeCreditAvailable?: boolean;
  bestScore: ScaleAwareScore | null;
  submissions: SubmissionSummary[];
  pagination: DashboardPagination;
}

export interface AnswerDetail {
  id: string;
  questionId: string;
  questionCategory: string;
  audioUrl: string | null;
  durationSeconds: number | null;
  score: number | null;
  rubric: RubricBreakdown | null;
  comments: string[];
}

/** One of the student's own Answers with the question as it was delivered. */
export interface AnswerReview {
  id: string;
  questionCategory: string;
  audioUrl: string | null;
  tasks: string[];
  cueCard: CueCard | null;
  options: DeliveredOption[] | null;
  durationSeconds: number | null;
  /** Signed for 300 s and audited on every fetch; null when nothing was uploaded. */
  videoUrl: string | null;
}

export interface SubmissionDetail {
  id: string;
  status: string;
  score: string | null;
  scoringSystem: ScoringSystem;
  testSet: TestSetRef | null;
  rubric: RubricBreakdown | null;
  /** Written feedback from both Examiners. */
  comments: string[];
  createdAt: string;
  answers: AnswerDetail[];
  /** VOIDED only: why the Submission was voided. */
  voidReason?: string | null;
  /** VOIDED only: the free retake from this void is still unused. */
  retakeCreditAvailable?: boolean;
}

export interface SubmissionStatusSnapshot {
  id: string;
  status: string;
  updatedAt: string;
}

interface DashboardResponse {
  status: string;
  data: DashboardStats;
}

interface SubmissionDetailResponse {
  status: string;
  data: SubmissionDetail;
}

/**
 * Fetch dashboard stats and submission history for the authenticated user.
 * GET /api/submissions?limit={limit}&cursor={cursor}
 */
export async function fetchDashboardStats(
  params: DashboardPageParams = {},
  signal?: AbortSignal,
): Promise<DashboardStats> {
  const query = new URLSearchParams();
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.cursor !== undefined) query.set("cursor", params.cursor);
  const queryString = query.toString();
  const endpoint = queryString ? `/submissions?${queryString}` : "/submissions";
  const res = await api.get<DashboardResponse>(endpoint, { signal });
  return res.data;
}

/**
 * Fetch a single submission with its answers. Video URLs come from
 * `fetchAnswerReview`, one answer at a time.
 * GET /api/submissions/:id
 */
export async function fetchSubmissionDetail(
  submissionId: string,
  signal?: AbortSignal,
): Promise<SubmissionDetail> {
  const res = await api.get<SubmissionDetailResponse>(
    `/submissions/${submissionId}`,
    { signal },
  );
  return res.data;
}

/**
 * Fetch one answer's question and a fresh video URL.
 * GET /api/submissions/:id/answers/:answerId/review
 */
export async function fetchAnswerReview(
  submissionId: string,
  answerId: string,
  signal?: AbortSignal,
): Promise<AnswerReview> {
  const res = await api.get<{ status: string; data: AnswerReview }>(
    `/submissions/${submissionId}/answers/${answerId}/review`,
    { signal },
  );
  return res.data;
}

export async function fetchSubmissionStatus(
  submissionId: string,
  signal?: AbortSignal,
): Promise<SubmissionStatusSnapshot> {
  const res = await api.get<{
    status: string;
    data: SubmissionStatusSnapshot;
  }>(`/submissions/${submissionId}/status`, { signal });
  return res.data;
}

export interface PaymentCheckout {
  paymentUrl: string;
  merchantReference: string;
  amount: number;
  currency: string;
}

/**
 * Create an iPaymu hosted checkout for a submission.
 * POST /api/payments/submissions/:id/pay
 */
export async function paySubmission(
  submissionId: string
): Promise<PaymentCheckout> {
  const res = await api.post<{ status: string; data: PaymentCheckout }>(
    `/payments/submissions/${submissionId}/pay`
  );
  return res.data;
}
