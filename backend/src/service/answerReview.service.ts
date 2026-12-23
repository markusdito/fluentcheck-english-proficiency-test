import { prisma } from "../config/db.js";
import { isSupportedManifestVersion } from "./assessmentSlots.js";
import { presentOptions, type CueCard, type PresentedOption } from "./questionContent.js";
import { COMPLETED_STATUSES, UUID_PATTERN } from "./submission.service.js";
import { assertLegacyAnswerQuestion, assertLegacySubmissionEvidence } from "./submissionManifest.service.js";
import {
  createOptionIconViewUrl,
  createQuestionAudioViewUrlFromMetadata,
  issueAnswerVideoUrl,
  type AnswerVideoViewer,
} from "./upload.service.js";

/** One recorded Answer as its student reviews it: the delivered question and the video. */
export interface AnswerReview {
  id: string;
  questionCategory: string;
  audioUrl: string | null;
  /** Question text in delivered order. */
  tasks: string[];
  cueCard: CueCard | null;
  options: PresentedOption[] | null;
  durationSeconds: number | null;
  /** Null when the recording is not uploaded. */
  videoUrl: string | null;
}

/** One error for every refusal, so a response never reveals that a Submission exists. */
export class AnswerReviewNotFoundError extends Error {
  constructor() {
    super("Recording not found");
    this.name = "AnswerReviewNotFoundError";
  }
}

/**
 * Let a student review one of their own Answers once recording is finished
 * (PRD FR-4.4). The question is the Delivered prompt snapshot; a Submission
 * without a manifest falls back to its source Question.
 */
export async function getAnswerReview(
  submissionId: string,
  answerId: string,
  viewer: AnswerVideoViewer,
): Promise<AnswerReview> {
  if (!UUID_PATTERN.test(submissionId) || !UUID_PATTERN.test(answerId)) {
    throw new AnswerReviewNotFoundError();
  }
  const answer = await prisma.answer.findFirst({
    where: {
      id: answerId,
      submissionId,
      submission: {
        studentId: viewer.id,
        status: { in: [...COMPLETED_STATUSES] },
        retentionStatus: "RETAINED",
      },
    },
    include: {
      submission: { select: { manifest: { select: { id: true, version: true } } } },
      manifestEntry: {
        select: {
          category: true,
          promptMediaStorageKey: true,
          promptMediaMimeType: true,
          cueCard: true,
          options: true,
          tasks: { orderBy: { deliveredOrder: "asc" }, select: { deliveredText: true } },
        },
      },
      question: {
        select: {
          category: true,
          audioUploadStatus: true,
          audioStorageKey: true,
          audioMimeType: true,
          tasks: { orderBy: { order: "asc" }, select: { promptText: true } },
        },
      },
    },
  });
  if (!answer) throw new AnswerReviewNotFoundError();

  // Sign the question first: a failure here must not leave a view in the audit.
  const question = await presentQuestion(answer);
  const videoUrl = await issueAnswerVideoUrl(answer, viewer, { context: "STUDENT_REVIEW" });
  return { id: answer.id, ...question, durationSeconds: answer.durationSeconds, videoUrl };
}

type QuestionContent = Pick<AnswerReview, "questionCategory" | "audioUrl" | "tasks" | "cueCard" | "options">;

async function presentQuestion(answer: {
  questionId: string | null;
  submission: { manifest: { id: string; version: number } | null };
  manifestEntry: {
    category: string;
    promptMediaStorageKey: string;
    promptMediaMimeType: string;
    cueCard: unknown;
    options: unknown;
    tasks: { deliveredText: string }[];
  } | null;
  question: {
    category: string;
    audioUploadStatus: string | null;
    audioStorageKey: string | null;
    audioMimeType: string | null;
    tasks: { promptText: string }[];
  } | null;
}): Promise<QuestionContent> {
  const { manifest } = answer.submission;
  if (manifest) {
    if (!isSupportedManifestVersion(manifest.version)) throw new Error("Unsupported manifest version");
    const entry = answer.manifestEntry;
    if (!entry) throw new Error("Manifest evidence unavailable");
    return {
      questionCategory: entry.category,
      audioUrl: await createQuestionAudioViewUrlFromMetadata(entry.promptMediaStorageKey, entry.promptMediaMimeType),
      tasks: entry.tasks.map((task) => task.deliveredText),
      cueCard: (entry.cueCard as CueCard | null) ?? null,
      options: await presentOptions(entry.options, createOptionIconViewUrl),
    };
  }

  assertLegacySubmissionEvidence(manifest);
  assertLegacyAnswerQuestion(answer);
  const { question } = answer;
  return {
    questionCategory: question.category,
    audioUrl:
      question.audioStorageKey && question.audioUploadStatus === "UPLOADED"
        ? await createQuestionAudioViewUrlFromMetadata(question.audioStorageKey, question.audioMimeType)
        : null,
    tasks: question.tasks.map((task) => task.promptText),
    cueCard: null,
    options: null,
  };
}
