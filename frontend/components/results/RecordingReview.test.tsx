import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnswerDetail, AnswerReview } from "@/lib/dashboard-api";
import { RecordingReview } from "./RecordingReview";

const mocks = vi.hoisted(() => ({ fetchAnswerReview: vi.fn() }));
vi.mock("@/lib/dashboard-api", () => ({ fetchAnswerReview: mocks.fetchAnswerReview }));

const UNAVAILABLE = "This recording isn't available.";

function answer(id: string, questionCategory: string, durationSeconds: number | null): AnswerDetail {
  return { id, questionId: `q-${id}`, questionCategory, audioUrl: null, durationSeconds, score: null, rubric: null, comments: [] };
}
const answers = [answer("a1", "PART_1A", 28), answer("a2", "PART_2", 87)];

function review(id: string, link: number, overrides: Partial<AnswerReview> = {}): AnswerReview {
  return {
    id,
    questionCategory: "PART_2",
    audioUrl: `https://r2.test/${id}/audio-${link}`,
    tasks: ["Where do you live?"],
    cueCard: { topic: "A memorable trip", points: ["Where", "Who with", "Why"] },
    options: null,
    durationSeconds: 87,
    videoUrl: `https://r2.test/${id}/video-${link}`,
    ...overrides,
  };
}

function renderReview(props: Partial<Parameters<typeof RecordingReview>[0]> = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RecordingReview submissionId="sub-1" answers={answers} canReview {...props} />
    </QueryClientProvider>,
  );
}

const part = (name: RegExp) => screen.getByRole("button", { name });
const videos = () => document.querySelectorAll("video");
const video = () => document.querySelector("video")!;
const audio = () => document.querySelector("audio")!;

/** Chrome fires `pause` right after `error` when a playing element loses its source. */
function failSource(element: HTMLMediaElement) {
  Object.defineProperty(element, "error", { configurable: true, value: { code: 2 } });
  fireEvent.error(element);
  fireEvent.pause(element);
}

async function openPart2() {
  fireEvent.click(part(/Part 2/));
  await waitFor(() => expect(videos()).toHaveLength(1));
}

describe("RecordingReview", () => {
  let play: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-23T10:00:00Z") });
    play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    let link = 0;
    mocks.fetchAnswerReview.mockImplementation(async (_submissionId: string, id: string) => review(id, ++link));
  });
  afterEach(() => vi.useRealTimers());

  it("loads nothing until a part is opened", () => {
    renderReview();
    expect(part(/Part 1 · Task 1A.*0:28/)).toHaveAttribute("aria-expanded", "false");
    expect(part(/Part 2.*1:27/)).toHaveAttribute("aria-expanded", "false");
    expect(mocks.fetchAnswerReview).not.toHaveBeenCalled();
    expect(videos()).toHaveLength(0);
  });

  it("shows the question and video of the opened part", async () => {
    renderReview();
    await openPart2();
    expect(mocks.fetchAnswerReview).toHaveBeenCalledTimes(1);
    expect(mocks.fetchAnswerReview).toHaveBeenCalledWith("sub-1", "a2", expect.anything());
    expect(screen.getByText("A memorable trip")).toBeInTheDocument();
    expect(screen.getByText("Where do you live?")).toBeInTheDocument();
    expect(audio()).toHaveAttribute("src", "https://r2.test/a2/audio-1");
    expect(video()).toHaveAttribute("src", "https://r2.test/a2/video-1");
  });

  it("keeps one part open, so the first video stops", async () => {
    renderReview();
    fireEvent.click(part(/Part 1/));
    await waitFor(() => expect(videos()).toHaveLength(1));
    fireEvent.click(part(/Part 2/));
    await waitFor(() => expect(video()).toHaveAttribute("src", "https://r2.test/a2/video-2"));
    expect(videos()).toHaveLength(1);
  });

  it("shows the question when the recording is missing", async () => {
    mocks.fetchAnswerReview.mockResolvedValue(review("a2", 1, { videoUrl: null }));
    renderReview();
    fireEvent.click(part(/Part 2/));
    expect(await screen.findByText(UNAVAILABLE)).toBeInTheDocument();
    expect(screen.getByText("Where do you live?")).toBeInTheDocument();
    expect(videos()).toHaveLength(0);
  });

  it("offers Try again when loading fails", async () => {
    mocks.fetchAnswerReview.mockRejectedValueOnce(new Error("offline"));
    renderReview();
    fireEvent.click(part(/Part 2/));
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't be loaded");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(videos()).toHaveLength(1));
    expect(mocks.fetchAnswerReview).toHaveBeenCalledTimes(2);
  });

  it("gets a new link and resumes when an old link fails", async () => {
    renderReview();
    await openPart2();
    video().currentTime = 12;
    fireEvent.play(video());
    fireEvent.timeUpdate(video());
    vi.setSystemTime(Date.now() + 300_000);
    failSource(video());

    await waitFor(() => expect(video()).toHaveAttribute("src", "https://r2.test/a2/video-2"));
    expect(mocks.fetchAnswerReview).toHaveBeenCalledTimes(2);
    video().currentTime = 0; // a real browser rewinds when the source changes
    fireEvent.loadedMetadata(video());
    expect(video().currentTime).toBe(12);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("does not start a paused video when its link is renewed", async () => {
    renderReview();
    await openPart2();
    fireEvent.play(video());
    fireEvent.pause(video());
    vi.setSystemTime(Date.now() + 300_000);
    fireEvent.error(video());
    await waitFor(() => expect(video()).toHaveAttribute("src", "https://r2.test/a2/video-2"));
    fireEvent.loadedMetadata(video());
    expect(play).not.toHaveBeenCalled();
  });

  it("does not loop when a fresh link fails", async () => {
    renderReview();
    await openPart2();
    fireEvent.error(video());
    expect(await screen.findByText(UNAVAILABLE)).toBeInTheDocument();
    expect(videos()).toHaveLength(0);
    expect(mocks.fetchAnswerReview).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 1_000);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(video()).toHaveAttribute("src", "https://r2.test/a2/video-2"));
  });

  it("does not reload on window focus or reconnect", async () => {
    renderReview();
    await openPart2();
    vi.setSystemTime(Date.now() + 60_000);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });
    expect(mocks.fetchAnswerReview).toHaveBeenCalledTimes(1);
    expect(video()).toHaveAttribute("src", "https://r2.test/a2/video-1");
  });

  it("renews expired question audio, keeps playing it and leaves the video alone", async () => {
    renderReview();
    await openPart2();
    fireEvent.play(audio());
    failSource(audio());
    await waitFor(() => expect(audio()).toHaveAttribute("src", "https://r2.test/a2/audio-2"));
    fireEvent.loadedMetadata(audio());
    expect(play).toHaveBeenCalledTimes(1);
    expect(mocks.fetchAnswerReview).toHaveBeenCalledTimes(2);
    expect(video()).toHaveAttribute("src", "https://r2.test/a2/video-1");
  });

  it("lists parts without playback when review is not allowed", () => {
    renderReview({ canReview: false });
    expect(screen.getByText(/Part 1 · Task 1A/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says when nothing was recorded", () => {
    renderReview({ answers: [] });
    expect(screen.getByRole("heading", { name: "Your recordings" })).toBeInTheDocument();
    expect(screen.getByText("No answers were recorded for this submission.")).toBeInTheDocument();
  });
});
