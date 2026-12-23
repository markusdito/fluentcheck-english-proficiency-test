"use client";

import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { slotLabel } from "@/lib/assessment-slots";
import { fetchAnswerReview, type AnswerDetail } from "@/lib/dashboard-api";
import { queryKeys } from "@/lib/query-keys";
import { QuestionAudioPlayer, formatClock } from "@/components/QuestionAudioPlayer";
import { card, h3, meta, secondaryButton } from "@/components/student/styles";
import { CueCardPanel, OptionsPanel } from "@/components/test/PromptDisplay";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";

/**
 * Signed links last 300 s. A video that fails on an older link most likely
 * expired and gets a new one; on a younger link the recording itself is gone,
 * so asking again on its own would only loop.
 */
const LINK_EXPIRED_AFTER_MS = 240_000;

interface RecordingReviewProps {
  submissionId: string;
  answers: AnswerDetail[];
  /** False while recording is unfinished or was abandoned: parts are listed only. */
  canReview: boolean;
}

/** The student's own Answers, each playable beside the question it answers. */
export function RecordingReview({ submissionId, answers, canReview }: RecordingReviewProps) {
  return (
    <section className={card} aria-labelledby="recordings-title">
      <h2 id="recordings-title" className={h3}>Your recordings</h2>
      <p className="mt-1.5 mb-2 text-[15px] text-sn-muted">
        Only you, your two examiners and administrators can watch these.
      </p>
      {answers.length === 0 ? (
        <p className="border-t border-sn-border pt-5 text-[15px] text-sn-muted">
          No answers were recorded for this submission.
        </p>
      ) : canReview ? (
        // One part open at a time. A closed part unmounts, which stops its
        // video, and reopening it asks for a fresh link.
        <Accordion>
          {answers.map((answer) => (
            <AccordionItem key={answer.id} value={answer.id} className="border-t border-sn-border not-last:border-b-0">
              <AccordionTrigger className="min-h-11 items-center gap-4 py-4 text-[15px]">
                <PartLabel answer={answer} />
              </AccordionTrigger>
              <AccordionContent className="h-auto pb-5">
                <AnswerPanel submissionId={submissionId} answerId={answer.id} />
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      ) : (
        <ul className="m-0 list-none p-0">
          {answers.map((answer) => (
            <li key={answer.id} className="flex gap-4 border-t border-sn-border py-4 text-[15px]">
              <PartLabel answer={answer} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PartLabel({ answer }: { answer: AnswerDetail }) {
  return (
    <>
      <span className="flex-1">{slotLabel(answer.questionCategory)}</span>
      {answer.durationSeconds != null && (
        <span className="font-normal tabular-nums text-sn-muted">{formatClock(answer.durationSeconds)}</span>
      )}
    </>
  );
}

function AnswerPanel({ submissionId, answerId }: { submissionId: string; answerId: string }) {
  // Every fetch issues an audited link, so only opening a part, an expired
  // link or the student's own retry may cause one.
  const query = useQuery({
    queryKey: queryKeys.answerReview(submissionId, answerId),
    queryFn: ({ signal }) => fetchAnswerReview(submissionId, answerId, signal),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const issuedAt = query.dataUpdatedAt;
  const [failedLink, setFailedLink] = useState<number | null>(null);
  const position = useRef(0);
  const playing = useRef(false);
  // Captured when the link fails: Chrome pauses a playing video right after.
  const resume = useRef<{ at: number; playing: boolean } | null>(null);

  const renewLink = () => void query.refetch({ cancelRefetch: false });
  const tryAgain = (
    <button type="button" className={secondaryButton} disabled={query.isFetching} onClick={renewLink}>
      Try again
    </button>
  );

  if (query.isPending) {
    return (
      <div className="grid min-h-40 place-items-center">
        <Loader2 className="size-6 animate-spin text-sn-muted" role="status" aria-label="Loading recording" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <div className="grid justify-items-start gap-4">
        <p role="alert" className="m-0 text-[15px] text-sn-danger">This recording couldn&apos;t be loaded.</p>
        {tryAgain}
      </div>
    );
  }

  const { audioUrl, tasks, cueCard, options, videoUrl } = query.data;
  const linkFailed = failedLink === issuedAt;

  const handleVideoError = () => {
    if (Date.now() - issuedAt < LINK_EXPIRED_AFTER_MS) {
      setFailedLink(issuedAt);
      return;
    }
    resume.current = { at: position.current, playing: playing.current };
    renewLink();
  };

  return (
    <div className="grid gap-5">
      {audioUrl && (
        <div className="grid gap-2">
          <p className={meta}>Question audio</p>
          <QuestionAudioPlayer
            audioUrl={audioUrl}
            compact
            // Fetched outside the query so the playing video keeps its link.
            refreshAudioUrl={async () => {
              const fresh = await fetchAnswerReview(submissionId, answerId);
              if (!fresh.audioUrl) throw new Error("Question audio is not available");
              return fresh.audioUrl;
            }}
          />
        </div>
      )}
      {tasks.length > 0 && (
        <ul className="m-0 grid list-none gap-1 p-0 text-base">
          {tasks.map((task, index) => (
            <li key={index}>{task}</li>
          ))}
        </ul>
      )}
      {cueCard && <CueCardPanel cueCard={cueCard} />}
      {options && options.length > 0 && <OptionsPanel options={options} />}

      {videoUrl && !linkFailed ? (
        <video
          src={videoUrl}
          controls
          controlsList="nodownload"
          playsInline
          preload="metadata"
          aria-label="Your recording"
          className="block max-h-[70vh] w-full rounded-2xl border border-sn-border bg-sn-fg"
          onPlay={() => {
            playing.current = true;
          }}
          onPause={() => {
            playing.current = false;
          }}
          onTimeUpdate={(event) => {
            position.current = event.currentTarget.currentTime;
          }}
          onLoadedMetadata={(event) => {
            if (!resume.current) return;
            const { at, playing: wasPlaying } = resume.current;
            resume.current = null;
            event.currentTarget.currentTime = at;
            // A refused play leaves the video paused at the right position.
            if (wasPlaying) event.currentTarget.play().catch(() => undefined);
          }}
          onError={handleVideoError}
        >
          <p className="p-4 text-sm text-sn-surface/70">Your browser does not support video playback.</p>
        </video>
      ) : (
        <div className="grid justify-items-start gap-4 rounded-2xl border border-sn-border bg-sn-bg p-5">
          <p role="status" className="m-0 text-[15px] text-sn-muted">This recording isn&apos;t available.</p>
          {linkFailed && tryAgain}
        </div>
      )}
    </div>
  );
}
