"use client";

import { useEffect, useState, useCallback, use, useMemo, useRef, useReducer } from "react";
import { useAssessmentStart } from "@/components/providers/AssessmentStartProvider";
import { useRecording } from "@/hooks/useRecording";
import { useCountdown } from "@/hooks/useCountdown";
import { WebcamPreview } from "@/components/test/WebcamPreview";
import { PromptDisplay } from "@/components/test/PromptDisplay";
import { SlotTimers } from "@/components/test/SlotTimers";
import { PageState } from "@/components/student/PageShell";
import { Pill } from "@/components/student/StatusPill";
import {
  card,
  container,
  ghostButton,
  h2,
  h3,
  meta,
  primaryButton,
  secondaryButton,
} from "@/components/student/styles";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { cn } from "@/lib/utils";
import { Loader2 } from "lucide-react";
import { abandonSubmission, abandonSubmissionOnLeave, completeSubmission, getPromptAudioUrl, sendHeartbeat } from "@/lib/test-api";
import { ApiError } from "@/lib/api";
import { initializePractice, initializeTest } from "@/lib/test-initialization";
import { slotLabel } from "@/lib/assessment-slots";
import { clearAssessmentStartIntent } from "@/lib/assessment-start-intent";
import { clearConsent, readConsent } from "@/lib/consent";
import { getPresignedUrl, uploadToR2, confirmUpload, type AnswerTechnicalFailure } from "@/lib/upload-api";
import type { Prompt, UploadStatus, QuestionUploadState } from "@/types/test";
import { areAllManifestEntriesUploaded, initializeUploadStates } from "@/lib/recording-upload-state";
import { entryMachinesReducer } from "@/lib/recording-state-machine";

type TestPhase = "loading" | "preparation" | "recording" | "finalizing" | "completed";

/** Prompt audio plays per slot, autoplay included (PRD FR-3.4). */
const PROMPT_MAX_PLAYS = 2;
/** A prompt URL re-sign that takes longer gives up, and preparation starts without the audio. */
const PROMPT_REFRESH_TIMEOUT_MS = 8_000;
const UPLOAD_ATTEMPTS = 3;
const UPLOAD_RETRY_DELAY_MS = 2000;
/** Takes not yet verified live only in page memory, failed ones included: leaving loses them. */
const PENDING_UPLOAD: UploadStatus[] = ["blob-ready", "signing", "getting-url", "uploading", "verifying", "error"];
/** Takes below either bound are saved but flagged as possibly short or silent (PRD FR-3.8). */
const MIN_TAKE_SECONDS = 2;
const MIN_TAKE_BYTES = 8192;
/** Keeps the IN_PROGRESS Submission alive; the server abandons it after 120 s of silence (PRD FR-2.7). */
const HEARTBEAT_INTERVAL_MS = 15_000;
const HEARTBEAT_RETRY_MS = 4_000;
const HEARTBEAT_TIMEOUT_MS = 8_000;
/** One proxy blip must not end a take: 3 × (8 s + 4 s) stays well inside the 120 s grace. */
const HEARTBEAT_LOST_AFTER_FAILURES = 3;

type UploadState = Record<string, QuestionUploadState>;

export default function TestPage({ params }: { params: Promise<{ testId: string }> }) {
  const { testId } = use(params);
  // Practice (PRD FR-3.3): same slot flow, takes discarded on the device.
  // ponytail: practice is a separate optional run of the Practice_Question
  // Test Set (offered to first-timers), not one sample slot inside every real
  // test. Inline it before Task 1A if pilots show candidates skip it (#171).
  const practice = testId === "practice";

  // The authenticated app provider owns the single stream across the
  // permission UI and this route. Assessment initialization waits for live
  // camera and microphone tracks.
  const {
    stream,
    requestPermissions,
    stopStream,
    mediaReady,
    isVideoReady,
    isAudioReady,
    videoError,
    audioError,
    monitorError,
    studentId,
    sessionPending,
    isLoading: mediaLoading,
  } = useAssessmentStart();

  // PRD FR-2.6: no capture and no Submission before informed consent, given
  // in the dashboard's consent + system check.
  const consentVersion = readConsent(studentId);

  const { blob, duration: recDuration, failure: recFailure, startRecording, stopRecording, resetRecording } = useRecording();

  const [questions, setQuestions] = useState<Prompt[]>([]);
  const [fetchError, setFetchError] = useState<{
    message: string;
    isSubmissionConflict: boolean;
  } | null>(null);
  const [submissionId, setSubmissionId] = useState<string | null>(null);
  const [testSetCode, setTestSetCode] = useState<string | null>(null);
  const [mediaRecoveryError, setMediaRecoveryError] = useState<string | null>(null);
  const [abandonPending, setAbandonPending] = useState(false);
  const [abandonError, setAbandonError] = useState<string | null>(null);
  const [showLeaveDialog, setShowLeaveDialog] = useState(false);

  // Slot flow: preparation → recording → finalizing → next slot, no manual controls.
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [phase, setPhase] = useState<TestPhase>("loading");
  const [playsUsed, setPlaysUsed] = useState<Record<string, number>>({});
  const [completionError, setCompletionError] = useState<string | null>(null);
  const [completionPending, setCompletionPending] = useState(false);
  const [submissionCompleted, setSubmissionCompleted] = useState(false);
  // Connection loss pauses the flow; a Submission the server already ended
  // (heartbeat silence or a leave beacon) cannot continue (PRD FR-2.7/2.8).
  // Any failed heartbeat pauses; only a confirmed failure ends a recording take.
  const [connectionLost, setConnectionLost] = useState(false);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [submissionEnded, setSubmissionEnded] = useState(false);

  // Upload state per manifest entry. Takes are kept in memory until verified
  // so a failed upload is retried without re-recording (one take per slot).
  const [uploadStates, setUploadStates] = useState<UploadState>({});
  const [, dispatchEntryMachine] = useReducer(entryMachinesReducer, {});
  const uploadRef = useRef<Map<string, Promise<void>>>(new Map());
  const takesRef = useRef<Map<string, { blob: Blob; durationSeconds: number; failure: AnswerTechnicalFailure | null }>>(new Map());
  const submissionIdRef = useRef<string | null>(null);
  // Capture failure of the current take. It travels with the upload, and the
  // server flags the Answer so the Submission goes to flag review (FR-3.7, FR-4.3).
  const takeFailureRef = useRef<AnswerTechnicalFailure | null>(null);

  // Set once the Submission left IN_PROGRESS here (completed, abandoned, ended)
  // so leaving the page does not abandon it again.
  const leftRef = useRef(false);

  useEffect(() => {
    submissionIdRef.current = submissionId;
  }, [submissionId]);

  // Guard against React StrictMode double-mount in dev mode
  const initCalled = useRef(false);

  const currentQuestion = questions[currentQuestionIndex];
  const totalQuestions = questions.length;
  const playsLeft = currentQuestion
    ? Math.max(0, PROMPT_MAX_PLAYS - (playsUsed[currentQuestion.id] ?? 0))
    : 0;
  const uploadsPending = Object.values(uploadStates).some((state) => PENDING_UPLOAD.includes(state.status));
  const recordingMutationPending = phase === "recording" || phase === "finalizing" || uploadsPending;

  // Fetch questions + create/replay the Submission only after media is ready.
  useEffect(() => {
    if (initCalled.current || sessionPending || !studentId || !mediaReady || !consentVersion) return;
    initCalled.current = true;

    const init = async () => {
      try {
        const initialized = practice ? await initializePractice() : await initializeTest(studentId, consentVersion);
        const states = initializeUploadStates(
          initialized.questions.map((question) => question.id),
          initialized.uploadedEntryIds,
        );
        // A reload normally starts a new Assessment (the leave beacon abandoned
        // this one); a replayed intent resumes at the first unverified slot.
        const firstOpen = initialized.questions.findIndex((question) => states[question.id]?.status !== "uploaded");
        setSubmissionId(initialized.submissionId);
        setTestSetCode(initialized.testSet?.code ?? null);
        setUploadStates(states);
        setCurrentQuestionIndex(Math.max(0, firstOpen));
        setQuestions(initialized.questions);
        if (firstOpen === -1 && initialized.questions.length > 0) setPhase("completed");
      } catch (err) {
        const isSubmissionConflict = err instanceof ApiError && err.statusCode === 409;
        const message = err instanceof Error ? err.message : "Failed to initialize Assessment";
        setFetchError({ message, isSubmissionConflict });
      }
    };

    init();
  }, [consentVersion, mediaReady, practice, sessionPending, studentId]);

  // Recording starts automatically when preparation ends (PRD FR-3.5). With a
  // device missing it still "starts": the hook hands back an empty failed take.
  const onPrepComplete = useCallback(() => {
    if (phase !== "preparation" || connectionLost || !currentQuestion) return;
    takeFailureRef.current = mediaReady ? null : !isVideoReady
      ? { type: "CAMERA_DROP", reason: "Camera was unavailable when the answer should start recording" }
      : { type: "TECHNICAL_FAILURE", reason: "Microphone was unavailable when the answer should start recording" };
    startRecording(mediaReady ? stream : null, currentQuestion.recordingDuration);
    setPhase("recording");
  }, [stream, mediaReady, isVideoReady, phase, connectionLost, startRecording, currentQuestion]);

  const prepCountdown = useCountdown(currentQuestion?.prepTime ?? 0, onPrepComplete);

  const handleRecoverMedia = useCallback(async () => {
    setMediaRecoveryError(null);
    const success = await requestPermissions();
    if (!success) {
      setMediaRecoveryError("Both a working camera and microphone are required to continue.");
    }
  }, [requestPermissions]);

  // Media recovery gate: starting the assessment was the consent gesture, so
  // request device access automatically instead of waiting for a click.
  const autoRecoverRef = useRef(false);
  useEffect(() => {
    const gateVisible =
      phase === "loading" && !mediaReady && !fetchError && !sessionPending && Boolean(studentId) &&
      Boolean(consentVersion);
    if (!gateVisible || autoRecoverRef.current || mediaLoading) return;
    autoRecoverRef.current = true;
    void handleRecoverMedia();
  }, [phase, mediaReady, fetchError, sessionPending, studentId, consentVersion, mediaLoading, handleRecoverMedia]);

  // Device or connection loss while recording ends the take with whatever was
  // captured; it is uploaded, flagged and never re-recorded (PRD FR-3.7, FR-4.3).
  // Loss during preparation does not pause the slot (#173).
  const failTake = useCallback((failure: AnswerTechnicalFailure) => {
    takeFailureRef.current ??= failure;
    stopRecording();
    setPhase("finalizing");
  }, [stopRecording]);

  useEffect(() => {
    if (mediaReady || phase !== "recording") return;
    // Media readiness is an external subscription boundary.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    failTake(isVideoReady
      ? { type: "TECHNICAL_FAILURE", reason: "Microphone stopped while the answer was recording" }
      : { type: "CAMERA_DROP", reason: "Camera stopped while the answer was recording" });
  }, [mediaReady, phase, isVideoReady, failTake]);

  // Recording needs no network; the upload retries once the connection returns.
  useEffect(() => {
    if (phase !== "recording") return;
    const handleOffline = () =>
      failTake({ type: "TECHNICAL_FAILURE", reason: "Connection lost while the answer was recording" });
    window.addEventListener("offline", handleOffline);
    return () => window.removeEventListener("offline", handleOffline);
  }, [phase, failTake]);

  useEffect(() => {
    if (!connectionFailed || phase !== "recording") return;
    // A heartbeat failure is an external connectivity signal.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    failTake({ type: "TECHNICAL_FAILURE", reason: "Connection lost while the answer was recording" });
  }, [connectionFailed, phase, failTake]);

  // Heartbeat while the real Submission is IN_PROGRESS. A network failure means
  // the connection may be lost (retry fast); it is confirmed after
  // HEARTBEAT_LOST_AFTER_FAILURES in a row or offline. 409/404 means the server ended it.
  const heartbeatActive = !practice && Boolean(submissionId) && !submissionCompleted && !submissionEnded;
  useEffect(() => {
    if (!heartbeatActive || !submissionId) return;
    let cancelled = false;
    let inFlight = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const beat = async () => {
      if (inFlight) return;
      inFlight = true;
      clearTimeout(timer);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), HEARTBEAT_TIMEOUT_MS);
      let next = HEARTBEAT_INTERVAL_MS;
      try {
        await sendHeartbeat(submissionId, controller.signal);
        failures = 0;
        if (!cancelled) {
          setConnectionLost(false);
          setConnectionFailed(false);
        }
      } catch (err) {
        // A 5xx usually means the proxy cannot reach the API: count it as a failure.
        if (err instanceof ApiError && err.statusCode < 500) {
          // 401 already redirects to login; stop instead of looping.
          if (err.statusCode === 401) cancelled = true;
          if (err.statusCode === 409 || err.statusCode === 404) {
            if (!cancelled) setSubmissionEnded(true);
            cancelled = true;
          }
        } else if (!cancelled) {
          failures += 1;
          setConnectionLost(true);
          if (failures >= HEARTBEAT_LOST_AFTER_FAILURES || !navigator.onLine) setConnectionFailed(true);
          next = HEARTBEAT_RETRY_MS;
        }
      } finally {
        clearTimeout(timeout);
        inFlight = false;
      }
      if (!cancelled) timer = setTimeout(beat, next);
    };
    const handleOffline = () => {
      setConnectionLost(true);
      setConnectionFailed(true);
    };
    const handleOnline = () => void beat();

    void beat();
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
    };
  }, [heartbeatActive, submissionId]);

  useEffect(() => {
    if (!submissionEnded) return;
    leftRef.current = true;
    stopStream();
    clearAssessmentStartIntent();
  }, [submissionEnded, stopStream]);

  // Closing, reloading or navigating away abandons the Submission (PRD FR-2.8).
  // Unmount covers client-side navigation, which fires no pagehide; under
  // StrictMode the dev remount happens before a Submission exists.
  const abandonOnLeave = useCallback(() => {
    const sid = submissionIdRef.current;
    if (practice || !sid || leftRef.current) return;
    leftRef.current = true;
    abandonSubmissionOnLeave(sid);
    clearAssessmentStartIntent();
  }, [practice]);

  useEffect(() => {
    window.addEventListener("pagehide", abandonOnLeave);
    return () => {
      window.removeEventListener("pagehide", abandonOnLeave);
      abandonOnLeave();
    };
  }, [abandonOnLeave]);

  // pagehide fires only once the student has committed to leaving, practice
  // included, so it is where the devices are released.
  useEffect(() => {
    window.addEventListener("pagehide", stopStream);
    return () => window.removeEventListener("pagehide", stopStream);
  }, [stopStream]);

  // Warn before leaving mid-take or with uploads pending or failed. The prompt
  // leaves the devices alone: a student who chooses "Stay" keeps recording.
  // Once the server has ended the Submission nothing left can be saved.
  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (recordingMutationPending && !submissionEnded) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const handlePopState = () => {
      stopStream();
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("popstate", handlePopState);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("popstate", handlePopState);
    };
  }, [recordingMutationPending, submissionEnded, stopStream]);

  // Transition from loading to preparation once questions and stream are ready
  useEffect(() => {
    if (questions.length > 0 && mediaReady && phase === "loading") {
      // This synchronizes two independently resolved external inputs.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPhase("preparation");
    }
  }, [questions, mediaReady, phase]);

  // Preparation starts when the prompt audio ends or cannot be played. A slot
  // without audio, or whose plays are used up, starts it immediately. Connection loss pauses it;
  // on reconnect it restarts from full prep time, at once if the prompt has
  // already played (its `ended` will not come again).
  const playsLeftRef = useRef(playsLeft);
  useEffect(() => {
    playsLeftRef.current = playsLeft;
  }, [playsLeft]);
  useEffect(() => {
    if (phase === "preparation" && !connectionLost) {
      prepCountdown.reset();
      if (!currentQuestion?.audioUrl || playsLeftRef.current < PROMPT_MAX_PLAYS) {
        prepCountdown.start();
      }
    }
    return () => {
      prepCountdown.pause();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, currentQuestionIndex, connectionLost]);

  const handlePromptAudioEnded = useCallback(() => {
    if (phase === "preparation" && !connectionLost && !prepCountdown.isRunning && !prepCountdown.isComplete) {
      prepCountdown.start();
    }
  }, [phase, connectionLost, prepCountdown]);

  // The prompt URLs from initialization expire after 300 s; later slots re-sign theirs.
  // Practice has no Submission to sign against, so its audio just falls back.
  const promptEntryId = currentQuestion?.id;
  const refreshPromptAudio = useMemo(
    () =>
      practice || !submissionId || !promptEntryId
        ? undefined
        : () => getPromptAudioUrl(submissionId, promptEntryId, AbortSignal.timeout(PROMPT_REFRESH_TIMEOUT_MS)),
    [practice, submissionId, promptEntryId],
  );

  const handlePromptPlayStarted = useCallback(() => {
    const entryId = currentQuestion?.id;
    if (!entryId) return;
    setPlaysUsed((prev) => ({ ...prev, [entryId]: (prev[entryId] ?? 0) + 1 }));
  }, [currentQuestion]);

  const setEntryStatus = useCallback((entryId: string, state: QuestionUploadState) => {
    setUploadStates((prev) => ({ ...prev, [entryId]: state }));
  }, []);

  /** Background upload with automatic retries; the flow never waits for it (PRD FR-5.4). */
  const startUpload = useCallback((entryId: string) => {
    const take = takesRef.current.get(entryId);
    const currentSubmissionId = submissionIdRef.current;
    if (!take || !currentSubmissionId || uploadRef.current.has(entryId)) return;

    const uploadPromise = (async () => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          setEntryStatus(entryId, { status: "signing" });
          dispatchEntryMachine({ entryId, event: { type: "UPLOAD_STARTED" } });
          // A confirm whose response was lost already verified (and flagged)
          // the Answer server-side; the retry's presign then reports it.
          const signed = await getPresignedUrl(currentSubmissionId, entryId, take.blob.type || "video/webm")
            .catch((err: unknown) => {
              if (err instanceof Error && err.message === "Answer already uploaded") return null;
              throw err;
            });

          if (signed) {
            setEntryStatus(entryId, { status: "uploading" });
            dispatchEntryMachine({ entryId, event: { type: "SIGNED" } });
            await uploadToR2(signed.presignedUrl, take.blob, { writeOnce: true });

            // Server verification phase.
            setEntryStatus(entryId, { status: "verifying" });
            dispatchEntryMachine({ entryId, event: { type: "UPLOAD_FINISHED" } });
            await confirmUpload(currentSubmissionId, entryId, {
              sizeBytes: take.blob.size,
              durationSeconds: take.durationSeconds,
              technicalFailure: take.failure ?? undefined,
            });
          }

          setEntryStatus(entryId, { status: "uploaded" });
          dispatchEntryMachine({ entryId, event: { type: "VERIFIED" } });
          takesRef.current.delete(entryId);
          return;
        } catch (err) {
          const message = err instanceof Error ? err.message : "Upload failed";
          console.error("Upload error for entry", entryId, err);
          dispatchEntryMachine({ entryId, event: { type: "FAILED", message } });
          if (attempt >= UPLOAD_ATTEMPTS) {
            setEntryStatus(entryId, { status: "error", error: message });
            return;
          }
          dispatchEntryMachine({ entryId, event: { type: "RETRY" } });
          await new Promise((resolve) => setTimeout(resolve, UPLOAD_RETRY_DELAY_MS * attempt));
        }
      }
    })().finally(() => {
      uploadRef.current.delete(entryId);
    });

    uploadRef.current.set(entryId, uploadPromise);
  }, [setEntryStatus]);

  const retryUpload = useCallback((entryId: string) => {
    if (!takesRef.current.has(entryId)) return;
    dispatchEntryMachine({ entryId, event: { type: "RETRY" } });
    startUpload(entryId);
  }, [startUpload]);

  // Failed uploads retry automatically when the connection returns.
  useEffect(() => {
    const handleOnline = () => {
      Object.entries(uploadStates).forEach(([entryId, state]) => {
        if (state.status === "error") retryUpload(entryId);
      });
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [uploadStates, retryUpload]);

  // The take ends when MediaRecorder hands over its blob (possibly partial or
  // empty): queue its upload and advance at once, with no preview or retry.
  useEffect(() => {
    if ((phase !== "recording" && phase !== "finalizing") || !currentQuestion || !blob) return;
    const entryId = currentQuestion.id;
    const failure: AnswerTechnicalFailure | null = takeFailureRef.current
      ?? (recFailure ? { type: "TECHNICAL_FAILURE", reason: recFailure } : null)
      ?? (recDuration < MIN_TAKE_SECONDS || blob.size < MIN_TAKE_BYTES
        ? { type: "TECHNICAL_FAILURE", reason: "Recording is shorter than 2 seconds or 8 KB; it may be short or silent" }
        : null);
    takeFailureRef.current = null;
    if (practice) {
      // ponytail: practice takes are dropped, never uploaded (PRD FR-3.3).
      // The blob arrives from MediaRecorder's asynchronous onstop callback.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEntryStatus(entryId, { status: "uploaded" });
    } else {
      takesRef.current.set(entryId, { blob, durationSeconds: recDuration, failure });
      setEntryStatus(entryId, { status: "blob-ready" });
      dispatchEntryMachine({ entryId, event: { type: "START_RECORDING" } });
      dispatchEntryMachine({ entryId, event: { type: "STOP_REQUESTED" } });
      dispatchEntryMachine({ entryId, event: { type: "BLOB_READY", blob } });
      startUpload(entryId);
    }
    resetRecording();
    if (currentQuestionIndex < totalQuestions - 1) {
      setCurrentQuestionIndex(currentQuestionIndex + 1);
      setPhase("preparation");
    } else {
      setPhase("completed");
    }
  }, [blob, recFailure, phase, practice, currentQuestion, currentQuestionIndex, totalQuestions, recDuration, resetRecording, setEntryStatus, startUpload]);

  const allUploaded = areAllManifestEntriesUploaded(
    questions.map((question) => question.id),
    uploadStates,
  );

  // Once every slot is recorded and every Answer verified, leave IN_PROGRESS.
  // The server re-checks the exact verified Answer set.
  useEffect(() => {
    if (practice || phase !== "completed" || !allUploaded || submissionCompleted || completionPending || completionError) return;
    const sid = submissionIdRef.current;
    if (!sid) return;

    setCompletionPending(true);
    setCompletionError(null);
    completeSubmission(sid)
      .then(() => {
        leftRef.current = true;
        setSubmissionCompleted(true);
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : "Failed to complete submission";
        setCompletionError(message);
      })
      .finally(() => setCompletionPending(false));
  }, [phase, practice, allUploaded, submissionCompleted, completionPending, completionError]);

  const retryCompletion = () => {
    setCompletionError(null);
    setSubmissionCompleted(false);
  };

  const handleFinishTest = () => {
    // The coordinator owns synchronous track cleanup and monitor teardown.
    stopStream();
    if (!practice) clearAssessmentStartIntent();
    window.location.href = "/dashboard";
  };

  const handleAbandonTest = async () => {
    if (practice) {
      stopStream();
      window.location.href = "/dashboard";
      return;
    }
    if (!submissionId || abandonPending) return;
    setAbandonPending(true);
    setAbandonError(null);
    try {
      await abandonSubmission(submissionId);
      leftRef.current = true;
      clearAssessmentStartIntent();
      stopStream();
      window.location.href = "/dashboard";
    } catch (error) {
      setAbandonError(error instanceof Error ? error.message : "Could not abandon this Assessment.");
    } finally {
      setAbandonPending(false);
    }
  };

  // Loading while the authenticated Student, media, and manifest are prepared.
  if (phase === "loading" && !fetchError && (sessionPending || (Boolean(studentId) && mediaReady && Boolean(consentVersion)))) {
    return (
      <PageState>
        <Loader2 className="mx-auto size-8 animate-spin text-sn-muted" aria-hidden="true" />
        <p className="mt-4 text-sn-muted" role="status">Loading questions…</p>
      </PageState>
    );
  }

  if (fetchError) {
    return (
      <PageState>
        <h1 className={h3}>{practice ? "Practice unavailable" : "Failed to load test"}</h1>
        <p className="mt-3 text-sn-muted">{fetchError.message}</p>
        {!fetchError.isSubmissionConflict && (
          <p className="mt-2 text-sm text-sn-muted">Please check your connection and try again.</p>
        )}
        <button
          type="button"
          className={`${primaryButton} mt-6 w-full`}
          onClick={() => {
            window.location.href = "/dashboard";
          }}
        >
          Return to dashboard
        </button>
      </PageState>
    );
  }

  if (submissionEnded) {
    return (
      <PageState>
        <h1 className={h3}>This Assessment has ended</h1>
        <p className="mt-3 text-sn-muted">
          The connection was lost for too long, so this Submission was closed. Answers already saved are
          kept. You can start a new Assessment from your dashboard.
        </p>
        <button
          type="button"
          className={`${primaryButton} mt-6 w-full`}
          onClick={() => {
            window.location.href = "/dashboard";
          }}
        >
          Return to dashboard
        </button>
      </PageState>
    );
  }

  // A failed session refresh keeps the last known Student, so a running Assessment continues.
  if (!sessionPending && !studentId) {
    return (
      <PageState>
        <h1 className={h3}>Session unavailable</h1>
        <p className="mt-3 text-sn-muted">Please sign in again before starting an Assessment.</p>
        <button type="button" className={`${primaryButton} mt-6 w-full`} onClick={() => window.location.reload()}>
          Try again
        </button>
      </PageState>
    );
  }

  if (phase === "loading" && !sessionPending && studentId && !consentVersion) {
    return (
      <PageState>
        <h1 className={h3}>Consent and system check needed</h1>
        <p className="mt-3 text-sn-muted">
          Start from your dashboard to read the recording consent and check your camera, microphone
          and voice before the test begins.
        </p>
        <button
          type="button"
          className={`${primaryButton} mt-6 w-full`}
          onClick={() => {
            stopStream();
            window.location.href = "/dashboard";
          }}
        >
          Return to dashboard
        </button>
      </PageState>
    );
  }

  if (phase === "loading" && !mediaReady && !fetchError && !sessionPending && studentId) {
    return (
      <PageState>
        <h1 className={h3}>Camera &amp; microphone required</h1>
        <p className="mt-3 text-sn-muted">
          This Assessment needs your webcam and microphone to record your responses.
        </p>
        <ul className="mt-5 list-none rounded-[10px] border border-sn-border bg-sn-surface p-4 text-left text-sm">
          <li>Webcam: {isVideoReady ? "ready" : videoError || "not ready"}</li>
          <li>Microphone: {isAudioReady ? "ready" : audioError || "not ready"}</li>
          {monitorError && <li>Mic monitor: unavailable; capture can continue</li>}
        </ul>
        <p className="mt-4 text-sm text-sn-muted" role="status">Requesting access to your camera and microphone…</p>
        {mediaRecoveryError && <p className="mt-3 text-sm text-sn-danger">{mediaRecoveryError}</p>}
      </PageState>
    );
  }

  const connectionBanner = connectionLost && (
    <p className="mb-5 flex items-center gap-2 rounded-[10px] bg-sn-field-amber p-4 text-[15px]" role="alert">
      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      Connection lost — reconnecting
    </p>
  );

  const screenTitle = practice
    ? "SPEAKNUSA PRACTICE TEST — NOT SCORED, NOTHING IS SAVED"
    : `SPEAKNUSA SPEAKING ASSESSMENT${testSetCode ? ` — TEST SET ${testSetCode}` : ""}`;

  // Every slot is recorded. The completion screen appears only once all
  // Answers are verified and the Submission has left IN_PROGRESS (FR-5.4).
  if (phase === "completed") {
    if (practice) {
      return (
        <TestShell title={screenTitle}>
          <article className={card}>
            <Pill tone="green">Practice complete</Pill>
            <h2 className={`${h2} mt-4`}>Nice work. You have tried all {totalQuestions} parts.</h2>
            <p className="mt-3 max-w-[60ch] text-pretty text-sn-muted">
              The real test works exactly the same way, with different questions. Your practice
              answers were not saved or scored. Practise again as often as you like.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-sn-border pt-5">
              <button
                type="button"
                className={primaryButton}
                onClick={() => {
                  // The real test needs its own consent and identity clip.
                  clearConsent();
                  stopStream();
                  window.location.href = "/dashboard?start=real";
                }}
              >
                Take the real test
              </button>
              <button type="button" className={secondaryButton} onClick={handleFinishTest}>
                Return to dashboard
              </button>
            </div>
          </article>
        </TestShell>
      );
    }
    if (allUploaded && submissionCompleted) {
      return (
        <TestShell title={screenTitle}>
          <article className={card}>
            <Pill tone="green">Saved for Evaluation</Pill>
            <h2 className={`${h2} mt-4`}>All {totalQuestions} answers successfully recorded and uploaded</h2>
            <dl className="mt-6 grid gap-4 border-t border-sn-border pt-5 sm:grid-cols-2">
              <div>
                <dt className={meta}>Submission Reference ID</dt>
                <dd className="m-0 mt-1 font-mono text-[15px] break-all">{submissionId}</dd>
              </div>
              <div>
                <dt className={meta}>Status</dt>
                <dd className="m-0 mt-1 text-[15px] font-semibold">Saved for Evaluation</dd>
              </div>
            </dl>
            <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-sn-border pt-5">
              <button type="button" className={primaryButton} onClick={handleFinishTest}>
                Return to dashboard
              </button>
            </div>
          </article>
        </TestShell>
      );
    }

    const verifiedCount = questions.filter((q) => uploadStates[q.id]?.status === "uploaded").length;
    // "error": upload failed, take kept in page memory for retry.
    const failedEntryIds = questions.filter((q) => uploadStates[q.id]?.status === "error").map((q) => q.id);
    return (
      <TestShell title={screenTitle}>
        <article className={card}>
          {connectionBanner}
          <h2 className={h2}>Saving your answers</h2>
          <p className={`${meta} mt-2`}>Keep this page open</p>
          {failedEntryIds.length === 0 && !completionError && (
            <p className="mt-5 flex items-center gap-2 text-[15px] text-sn-muted" role="status">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              {completionPending
                ? "Finalizing your submission…"
                : `Uploading answers · ${verifiedCount} of ${totalQuestions} saved`}
            </p>
          )}
          {failedEntryIds.length > 0 && (
            <div className="mt-5 rounded-[10px] bg-sn-field-amber p-4 text-[15px]" role="alert">
              <p className="m-0">
                {failedEntryIds.length} answer{failedEntryIds.length !== 1 ? "s" : ""} could not be saved.{" "}
                Check your connection and retry. These recordings are only on this page until they upload;
                closing or reloading it loses them.
              </p>
              <button
                type="button"
                className={`${secondaryButton} mt-3`}
                onClick={() => failedEntryIds.forEach(retryUpload)}
              >
                Retry upload
              </button>
            </div>
          )}
          {completionError && (
            <div className="mt-5 rounded-[10px] bg-sn-field-amber p-4 text-[15px]" role="alert">
              <p className="m-0">Could not finalize this submission: {completionError}</p>
              <button type="button" className={`${secondaryButton} mt-3`} onClick={retryCompletion}>
                Retry submission
              </button>
            </div>
          )}
        </article>
      </TestShell>
    );
  }

  const preparing = phase === "preparation";
  const recording = phase === "recording" || phase === "finalizing";
  const recordingRemaining = recording
    ? Math.max(0, currentQuestion.recordingDuration - recDuration)
    : currentQuestion.recordingDuration;

  return (
    <TestShell
      title={screenTitle}
      action={
        <button
          type="button"
          className={ghostButton}
          onClick={() => setShowLeaveDialog(true)}
          disabled={abandonPending || (!practice && recordingMutationPending)}
        >
          {practice ? "Leave practice" : "Leave assessment"}
        </button>
      }
    >
      <section aria-labelledby="stage-head">
        {connectionBanner}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-5">
          <h2 id="stage-head" className="m-0 text-[22px] font-semibold">
            {slotLabel(currentQuestion.category)}
          </h2>
          <div
            className="flex items-center gap-2"
            role="img"
            aria-label={`Answer ${currentQuestionIndex + 1} of ${totalQuestions}`}
          >
            {questions.map((q, i) => (
              <span
                key={q.id}
                className={cn(
                  "h-1.5 w-8 rounded-full transition-colors",
                  i === currentQuestionIndex ? "bg-sn-fg" : i < currentQuestionIndex ? "bg-sn-ink-green" : "bg-sn-border",
                )}
              />
            ))}
          </div>
        </div>

        <div className="grid items-start gap-x-8 min-[921px]:grid-cols-[minmax(0,1fr)_320px] min-[921px]:grid-rows-[auto_1fr]">
          <div className="min-[921px]:col-start-1 min-[921px]:row-start-1">
            <PromptDisplay
              questionNumber={currentQuestionIndex + 1}
              totalQuestions={totalQuestions}
              audioUrl={currentQuestion.audioUrl}
              tasks={currentQuestion.tasks}
              cueCard={currentQuestion.cueCard}
              options={currentQuestion.options}
              autoPlay
              playsLeft={playsLeft}
              onPlayStarted={handlePromptPlayStarted}
              audioLocked={!preparing}
              onAudioEnded={handlePromptAudioEnded}
              refreshAudioUrl={refreshPromptAudio}
              onAudioFailed={handlePromptAudioEnded}
            />
            {currentQuestion.category === "PART_2" && (
              <p className="mt-4 mb-0 text-[15px] text-sn-muted">
                You may make brief notes on paper during preparation.
              </p>
            )}
          </div>

          <WebcamPreview
            stream={stream}
            status={recording ? "recording" : "standby"}
            className="mt-5 max-w-[360px] max-[640px]:max-w-none min-[921px]:sticky min-[921px]:top-[88px] min-[921px]:col-start-2 min-[921px]:row-span-2 min-[921px]:row-start-1 min-[921px]:mt-0 min-[921px]:max-w-none"
          />

          <div className="min-[921px]:col-start-1 min-[921px]:row-start-2">
            <SlotTimers
              prepRemaining={preparing ? prepCountdown.seconds : 0}
              recordingRemaining={recordingRemaining}
              preparing={preparing}
              recording={recording}
            />
            {recording && (
              // Ends the take early; the blob effect above uploads it and advances.
              <button
                type="button"
                className={`${primaryButton} mt-5`}
                disabled={phase === "finalizing"}
                onClick={() => {
                  stopRecording();
                  setPhase("finalizing");
                }}
              >
                {phase === "finalizing" ? "Saving answer…" : "Stop and submit answer"}
              </button>
            )}
            {preparing && !connectionLost && !prepCountdown.isRunning && (
              <p className="mt-3 mb-0 text-[15px] text-sn-muted">Preparation begins when the question audio ends.</p>
            )}
            <p className="sr-only" aria-live="assertive">
              {recording ? "Recording started." : preparing && prepCountdown.isRunning ? "Preparation started." : ""}
            </p>

            {!mediaReady && (
              // Non-blocking: the timers keep running; reconnecting saves the next takes.
              <div className="mt-5 rounded-[10px] bg-sn-field-amber p-4 text-[15px]" role="alert">
                <p className="m-0">
                  {!isVideoReady ? "Camera" : "Microphone"} disconnected. The test continues; this answer is
                  saved and flagged for review. Reconnect to record the next answers.
                </p>
                <button
                  type="button"
                  className={`${secondaryButton} mt-3`}
                  onClick={() => void handleRecoverMedia()}
                  disabled={mediaLoading}
                >
                  Reconnect devices
                </button>
                {mediaRecoveryError && <p className="mt-2 mb-0 text-sn-danger">{mediaRecoveryError}</p>}
              </div>
            )}

            {abandonError && (
              <p className="mt-5 rounded-[10px] bg-sn-field-amber p-4 text-[15px]">
                Could not leave this Assessment: {abandonError}
              </p>
            )}
          </div>
        </div>
      </section>

      <AlertDialog open={showLeaveDialog} onOpenChange={setShowLeaveDialog}>
        <AlertDialogContent className="max-w-[480px]! gap-0 rounded-2xl bg-sn-surface p-7 font-albert text-sn-fg ring-sn-border">
          <AlertDialogTitle className={`${h3} mb-3`}>
            {practice ? "Leave practice and go to the dashboard?" : "Leave the test and go to the dashboard?"}
          </AlertDialogTitle>
          <AlertDialogDescription className="mb-3 text-[15px] text-sn-muted">
            {practice
              ? "Nothing from practice is saved. You can practise again or take the real test any time."
              : "Leaving abandons this Submission. Answers already recorded are kept, and you will start a new Assessment next time."}
          </AlertDialogDescription>
          <p className="mt-0 mb-5 text-[15px] text-sn-muted">The timer keeps running while this message is open.</p>
          <div className="flex flex-wrap justify-end gap-3">
            <AlertDialogPrimitive.Close className={secondaryButton}>Stay in the test</AlertDialogPrimitive.Close>
            <button
              type="button"
              className={primaryButton}
              disabled={abandonPending}
              onClick={() => {
                setShowLeaveDialog(false);
                void handleAbandonTest();
              }}
            >
              {practice ? "Leave practice" : "Abandon and leave"}
            </button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </TestShell>
  );
}

/** SpeakNusa test-runner frame: brand bar, screen title, stage column, footer. */
function TestShell({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-sn-bg font-albert text-base leading-[1.55] text-sn-fg antialiased">
      <header className="sticky top-0 z-10 border-b border-sn-border bg-sn-bg/92 backdrop-blur-md">
        <div className={`${container} flex items-center justify-between gap-3 py-3.5`}>
          <span className="text-[17px] font-normal lowercase tracking-[-0.01em] min-[381px]:text-[19px]">
            <b className="font-bold">speak</b>nusa
          </span>
          {action}
        </div>
      </header>
      <main id="content" className={`${container} max-w-[960px]! py-12`}>
        <h1 className={`${meta} mb-6 font-semibold text-sn-fg`}>{title}</h1>
        {children}
      </main>
      <footer className="mt-14 border-t border-sn-border py-14 text-[13px] text-sn-muted">
        <div className={container}>© 2026 SpeakNusa · English speaking assessment</div>
      </footer>
    </div>
  );
}
