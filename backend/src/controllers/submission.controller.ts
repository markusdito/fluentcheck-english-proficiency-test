import type { Request, Response } from "express";
import {
  completeSubmission,
  getStudentDashboard,
  getSubmissionDetail,
  getSubmissionStatus,
  abandonSubmission,
  recordSubmissionHeartbeat,
  SubmissionNotInProgressError,
  InvalidDashboardCursorError,
  type DashboardQuery,
} from "../service/submission.service.js";
import {
  ActiveSubmissionConflictError,
  AssessmentUnavailableError,
  AssessmentStartIntentClosedError,
  CONSENT_TEXT_VERSION,
  IdempotencyKeyConflictError,
  initializeManifestSubmission,
  resumeManifestSubmission,
} from "../service/manifestSubmissionInitialization.service.js";
import { AnswerReviewNotFoundError, getAnswerReview } from "../service/answerReview.service.js";
import { createStudentPromptAudioViewUrl } from "../service/upload.service.js";
import { getRequestId } from "../middleware/request-id.middleware.js";
import { buildPracticeDelivery } from "../service/test-question-delivery.service.js";
import { ManifestEvidenceUnavailableError } from "../service/submissionManifestDelivery.service.js";

function sendAssessmentUnavailable(res: Response) {
  res.setHeader("Retry-After", "5");
  res.status(503).json({
    error: "Assessment unavailable",
    code: "ASSESSMENT_UNAVAILABLE",
    retryable: true,
    retryAfterSeconds: 5,
  });
}

/**
 * POST /api/submissions
 * Create a new test submission for the authenticated student.
 */
export async function startSubmission(req: Request, res: Response) {
  try {
    const userId = req.user!.id;
    // PRD FR-2.6: no Submission (and so no recording) without informed
    // consent to the current consent text.
    const consentVersion = (req.body as { consentVersion?: unknown } | undefined)?.consentVersion;
    if (consentVersion !== CONSENT_TEXT_VERSION) {
      res.status(400).json({
        error: "Informed consent to the current consent text is required",
        code: "CONSENT_REQUIRED",
        retryable: false,
        consentVersion: CONSENT_TEXT_VERSION,
      });
      return;
    }
    const submission = await initializeManifestSubmission(
      userId,
      req.header("Idempotency-Key") ?? undefined,
      { requestId: getRequestId(res), consentVersion },
    );
    res.setHeader("Cache-Control", "no-store");
    res.status(201).json({
      status: "success",
      data: submission,
    });
  } catch (error) {
    if (error instanceof ActiveSubmissionConflictError) {
      res.status(409).json({
        error: error.message,
        code: error.code,
        retryable: true,
        submissionId: error.submissionId,
      });
      return;
    }
    if (error instanceof IdempotencyKeyConflictError) {
      res.status(409).json({ error: error.message, code: error.code, retryable: false });
      return;
    }
    if (error instanceof AssessmentStartIntentClosedError) {
      res.status(409).json({
        error: error.message,
        code: error.code,
        retryable: false,
        submissionStatus: error.submissionStatus,
      });
      return;
    }
    if (error instanceof AssessmentUnavailableError) {
      sendAssessmentUnavailable(res);
      return;
    }
    console.error("Create submission error:", error);
    res.status(500).json({ error: "Failed to create submission" });
  }
}

/** POST /api/submissions/:id/abandon — explicitly end an active attempt. */
export async function abandonSubmissionById(req: Request, res: Response) {
  try {
    const submissionId = req.params.id as string;
    if (!submissionId) {
      res.status(400).json({ error: "Submission ID is required" });
      return;
    }
    const data = await abandonSubmission(submissionId, req.user!.id);
    res.status(200).json({ status: "success", data });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to abandon submission";
    const status = message === "Submission not found" || message === "Unauthorized" ? 404 : 409;
    res.status(status).json({ error: message });
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** POST /api/submissions/:id/heartbeat — the Assessment client is still alive (PRD FR-2.7). */
export async function heartbeatSubmissionById(req: Request, res: Response) {
  const submissionId = req.params.id as string;
  if (!UUID_RE.test(submissionId)) {
    res.status(400).json({ error: "A valid ID is required", code: "VALIDATION_ERROR" });
    return;
  }
  try {
    const data = await recordSubmissionHeartbeat(submissionId, req.user!.id);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ status: "success", data });
  } catch (error) {
    if (error instanceof SubmissionNotInProgressError) {
      res.status(409).json({
        error: error.message,
        code: error.code,
        retryable: false,
        submissionStatus: error.submissionStatus,
      });
      return;
    }
    const message = error instanceof Error ? error.message : "";
    if (message === "Submission not found" || message === "Submission is not available") {
      res.status(404).json({ error: "Submission not found" });
      return;
    }
    console.error("Submission heartbeat error:", error);
    res.status(500).json({ error: "Failed to record heartbeat" });
  }
}

export async function resumeActiveSubmission(req: Request, res: Response) {
  try {
    const data = await resumeManifestSubmission(req.user!.id, {
      requestId: getRequestId(res),
    });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ status: "success", data });
  } catch (error) {
    if (error instanceof AssessmentUnavailableError && error.message !== "No active assessment") {
      sendAssessmentUnavailable(res);
      return;
    }
    const message = error instanceof Error ? error.message : "Assessment unavailable";
    res.status(404).json({ error: message });
  }
}

/** GET /api/submissions/practice — unscored practice run; creates no Submission. */
export async function getPracticeDelivery(_req: Request, res: Response) {
  try {
    const data = await buildPracticeDelivery();
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ status: "success", data });
  } catch (error) {
    if (error instanceof ManifestEvidenceUnavailableError) {
      console.error("Practice delivery unavailable", { diagnostics: error.diagnostics });
      sendAssessmentUnavailable(res);
      return;
    }
    console.error("Error preparing practice:", error);
    res.status(500).json({ error: "Failed to prepare practice" });
  }
}

/** GET /api/submissions/:id/prompts/:manifestEntryId — owner-scoped prompt media. */
export async function getStudentPromptAudioUrl(req: Request, res: Response) {
  try {
    const url = await createStudentPromptAudioViewUrl(
      req.params.id as string,
      req.params.manifestEntryId as string,
      req.user!.id,
    );
    res.status(200).json({ status: "success", data: { url } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Question not found";
    res.status(message === "Question not found" ? 404 : 500).json({ error: message });
  }
}

/**
 * POST /api/submissions/:id/complete
 * Mark a submission as complete after all answers have been uploaded.
 * Routes it to payment or examiner assignment using the current app setting.
 */
export async function finishSubmission(req: Request, res: Response) {
  try {
    const submissionId = req.params.id as string;
    const userId = req.user!.id;

    if (!submissionId) {
      res.status(400).json({ error: "Submission ID is required" });
      return;
    }

    await completeSubmission(submissionId, userId);
    res.status(200).json({
      status: "success",
      message: "Submission completed successfully",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to complete submission";
    const status =
      message === "Submission not found" || message === "Unauthorized"
        ? 404
        : message === "Submission is not in progress" ||
          message === "No answers recorded" ||
          message === "Submission does not contain the exact verified answer set" ||
          message.startsWith("Not all answers uploaded")
        ? 400
        : 500;
    res.status(status).json({ error: message });
  }
}

/**
 * GET /api/submissions
 * Fetch dashboard stats and submission history for the authenticated student.
 */
export async function getDashboard(req: Request, res: Response) {
  try {
    const userId = req.user!.id;
    const query: DashboardQuery = {};
    if (req.query.limit !== undefined) {
      if (typeof req.query.limit !== "string") {
        res.status(400).json({ error: "limit must be a positive integer" });
        return;
      }
      const limit = Number(req.query.limit);
      if (!Number.isSafeInteger(limit) || limit < 1) {
        res.status(400).json({ error: "limit must be a positive integer" });
        return;
      }
      query.limit = limit;
    }
    if (req.query.cursor !== undefined) {
      if (typeof req.query.cursor !== "string" || req.query.cursor.length === 0) {
        res.status(400).json({ error: "cursor is invalid" });
        return;
      }
      query.cursor = req.query.cursor;
    }

    const data = await getStudentDashboard(userId, query);
    res.status(200).json({
      status: "success",
      data,
    });
  } catch (error) {
    if (error instanceof InvalidDashboardCursorError) {
      res.status(400).json({ error: "cursor is invalid" });
      return;
    }
    console.error("Get dashboard error:", error);
    res.status(500).json({ error: "Failed to load dashboard data" });
  }
}

/**
 * GET /api/submissions/:id
 * Fetch a single submission with answers and presigned video URLs.
 */
export async function getSubmissionById(req: Request, res: Response) {
  try {
    const submissionId = req.params.id as string;
    const userId = req.user!.id;

    if (!submissionId) {
      res.status(400).json({ error: "Submission ID is required" });
      return;
    }

    const data = await getSubmissionDetail(submissionId, userId);
    res.status(200).json({
      status: "success",
      data,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to load submission";
    const status = message === "Submission not found" || message === "Unauthorized"
      ? 404
      : message === "Answer not found" || message === "Video not yet uploaded"
        ? 404
        : 500;
    res.status(status).json({ error: message });
  }
}

/**
 * GET /api/submissions/:id/answers/:answerId/review
 * One recorded Answer with its question, for the student who recorded it.
 */
export async function getAnswerReviewById(req: Request, res: Response) {
  try {
    const data = await getAnswerReview(
      req.params.id as string,
      req.params.answerId as string,
      req.user!,
    );
    res.status(200).json({ status: "success", data });
  } catch (error) {
    if (error instanceof AnswerReviewNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    res.status(500).json({ error: "Failed to load recording" });
  }
}

/** GET /api/submissions/:id/status — status-only snapshot for the owner. */
export async function getSubmissionStatusById(req: Request, res: Response) {
  try {
    const submissionId = req.params.id as string;
    if (!submissionId) {
      res.status(400).json({ error: "Submission ID is required" });
      return;
    }

    const data = await getSubmissionStatus(submissionId, req.user!.id);
    res.status(200).json({ status: "success", data });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to load submission status";
    res.status(message === "Submission not found" ? 404 : 500).json({
      error: message,
    });
  }
}
