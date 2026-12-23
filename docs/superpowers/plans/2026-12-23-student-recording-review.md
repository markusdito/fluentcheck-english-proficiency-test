# Student Recording Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Students can watch each of their own recordings, next to its question, on the result page at any status after the test is finished.

**Architecture:** A new owner-only route returns the question and an audited video link for one Answer. The result page calls it when the student opens a part in an accordion, so page load issues no video links. Consent text, FAQ and documents change to match.

**Tech Stack:** Express, Prisma 7 and PostgreSQL 17 (backend); Next.js 16.5, React 19, TanStack Query 5 and Base UI accordion (frontend); `node:test` with Testcontainers, and Vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-student-recording-review-design.md` (Linear SPE-1)

## Global Constraints

- Allowed statuses: `AWAITING_PAYMENT`, `PAID`, `SCORING`, `FLAG_REVIEW`, `SCORED`, `CERTIFIED`, `VOIDED`. Never `IN_PROGRESS` or `ABANDONED`.
- Every refusal is the same 404, with no audit record.
- Video links come only from `issueAnswerVideoUrl` (300 seconds, one `AnswerMediaViewEvent` each).
- `GET /api/submissions/:id` never returns a video link.
- No download button. No change to retention.
- Read the relevant guide in `frontend/node_modules/next/dist/docs/` before changing frontend code (`frontend/AGENTS.md`).
- Commit messages have no co-author trailer.
- `backend/dist/` is tracked but stale. After `npm run build`, run `git checkout -- dist && git clean -fdq -- dist` in `backend/`.

**Setup, once:** run `npm ci` in `backend/` and in `frontend/`. Docker must be running for integration tests. Run backend tests with `DOTENV_CONFIG_PATH=/dev/null` and the `env:` values from `.github/workflows/ci.yml`.

## Review Focus

1. The database says a recording exists but the file is gone from storage: the student sees "This recording isn't available.", not a spinner or a loop of new links. (Task 2)
2. The student opens another part while a video is playing: the first video stops. (Task 2)
3. The student switches tabs or briefly loses connection while watching: the video does not restart and no new link is issued. (Task 2)
4. The question audio link has expired by the time the student presses play: the audio still plays. (Task 2)
5. The address contains a malformed ID: 404, not a server error. (Task 1)

---

### Task 1: Owner-only review route

**Files:**
- Create: `backend/src/service/answerReview.service.ts`
- Create: `backend/prisma/migrations/20261223000000_student_answer_review/migration.sql`
- Modify: `backend/prisma/schema.prisma` (enum `AnswerMediaViewContext`), then regenerate the tracked `backend/src/generated/`
- Modify: `backend/src/service/submission.service.ts` (exports, slot order, FR-4.4 comments)
- Modify: `backend/src/controllers/submission.controller.ts`, `backend/src/routes/submission.routes.ts`
- Modify: `backend/docs/BACKEND_ARCHITECTURE.md`
- Test: `backend/test/integration/answerVideoAccess.test.ts`

**Interfaces:**
- Consumes: `issueAnswerVideoUrl`, `AnswerVideoViewer`, `createQuestionAudioViewUrlFromMetadata`, `createOptionIconViewUrl` (`upload.service.ts`); `presentOptions`, `CueCard`, `PresentedOption` (`questionContent.ts`); `isSupportedManifestVersion` (`assessmentSlots.ts`); `assertLegacySubmissionEvidence`, `assertLegacyAnswerQuestion` (`submissionManifest.service.ts`).
- Produces: `GET /api/submissions/:id/answers/:answerId/review`, returning `{ status: "success", data: AnswerReview }`:

```ts
export interface AnswerReview {
  id: string;
  questionCategory: string;
  audioUrl: string | null;
  tasks: string[]; // in delivered order
  cueCard: CueCard | null;
  options: PresentedOption[] | null;
  durationSeconds: number | null;
  videoUrl: string | null; // null when the Answer is not UPLOADED
}
export class AnswerReviewNotFoundError extends Error {} // message: "Recording not found"
export async function getAnswerReview(
  submissionId: string, answerId: string, viewer: AnswerVideoViewer,
): Promise<AnswerReview>;
```

- [ ] **Step 1: Write the failing tests**

Add to `answerVideoAccess.test.ts`, using its `user`, `scoringSubmission`, `request` and `views` helpers. `review(submissionId, answerId, userId)` is a small local wrapper around `request("GET", …)`.

```ts
test("the owner reviews an Answer at every finished status, each link audited", async () => {
  // for each status in the 7 allowed statuses: update the Submission, then
  assert.equal(response.status, 200);
  assert.match(data.videoUrl, /^https:\/\/.*X-Amz-Expires=300/);
  // after the loop: 7 events, all with
  // context "STUDENT_REVIEW", viewerId student.id, viewerRole "STUDENT", answerId answer.id
});

test("a review carries the delivered question", async () => {
  // PART_2 Answer: data.cueCard.topic === "A memorable trip"; data.options === null
  // PART_3 Answer: data.options.length === 4; options[0].iconUrl matches /^https:\/\//
  // PART_1A Answer with one manifestTask ("Where do you live?"): data.tasks deepEqual ["Where do you live?"]
  // every one: data.audioUrl matches /^https:\/\//
});

test("a missing recording still returns its question", async () => {
  // Answer set to uploadStatus "PENDING": 200, videoUrl null, audioUrl present, 0 events
});

test("everyone else and every other state gets the same 404, unaudited", async () => {
  // another student; an assigned Examiner; an Admin; status IN_PROGRESS; status ABANDONED;
  // a Submission whose retentionStatus is not RETAINED;
  // an Answer belonging to a different Submission of the same student;
  // "not-a-uuid" as submission id; "not-a-uuid" as answer id
  // each: status 404, body deepEqual { error: "Recording not found" }
  // views(...) is empty for both Submissions
});

test("a former student who became an Examiner can still review their own Answer", async () => {
  // role updated to EXAMINER: 200, event.viewerRole === "EXAMINER"
});
```

Rename "the student never receives an Answer video URL after the test" to "the submission detail issues no Answer video URL and lists Answers in slot order". Keep its assertions and add:

```ts
assert.deepEqual(detail.answers.map((a: { questionCategory: string }) => a.questionCategory), [...SLOTS]);
```

- [ ] **Step 2: Run them and see them fail**

Run in `backend/`: `npx tsx --test test/integration/answerVideoAccess.test.ts`
Expected: the new tests fail (the route returns Express's own 404), and the slot-order assertion fails.

- [ ] **Step 3: Add the audit context**

Add `STUDENT_REVIEW` to the enum in `schema.prisma`. The migration is one line:

```sql
ALTER TYPE "AnswerMediaViewContext" ADD VALUE 'STUDENT_REVIEW';
```

Run `npx prisma validate --schema prisma/schema.prisma && npx prisma generate --schema prisma/schema.prisma`.

- [ ] **Step 4: Implement `getAnswerReview`**

- Export `COMPLETED_STATUSES` (typed `readonly SubmissionStatus[]`) and `UUID_PATTERN` from `submission.service.ts`. `COMPLETED_STATUSES` is already exactly the allowed list.
- Check both IDs against `UUID_PATTERN`, then load the Answer in one query filtered by answer ID, submission ID, owner, status and `retentionStatus: "RETAINED"`. No row means `AnswerReviewNotFoundError`.
- Read the question from the manifest entry. Without a manifest, use the source Question's tasks and audio, as `getExaminerAssignmentDetail` does, with the same evidence checks and errors.
- Sign the question audio and option icons first and call `issueAnswerVideoUrl` last, so a failed response never leaves an audit record.

- [ ] **Step 5: Add the route and slot order**

- Controller `getAnswerReviewById(req, res)`: 200 with the review; `AnswerReviewNotFoundError` becomes 404 `{ error: "Recording not found" }`; anything else becomes 500 `{ error: "Failed to load recording" }`.
- Route: `router.get("/:id/answers/:answerId/review", verifyToken, getAnswerReviewById)`, placed before `GET /:id`. No `studentOnly`, for the same reason as `GET /:id`.
- In `getSubmissionDetail`, select `deliveryPosition` and sort Answers by it. Submissions without a manifest keep recording order.
- Change the two "never views" comments in `submission.service.ts` to say video links are issued only by the review route.

- [ ] **Step 6: Document the route**

In `BACKEND_ARCHITECTURE.md`, add the marker `<!-- route: GET /api/submissions/:id/answers/:answerId/review | source=backend/src/routes/submission.routes.ts -->` and its table row. Update the `GET /api/submissions/:id` row and the "Answer videos are viewable only by" paragraph to include the owner and `STUDENT_REVIEW`.

- [ ] **Step 7: Verify and commit**

Run in `backend/`: `npm run build && npm run test:critical && npm run test:unit`. From the root: `node scripts/check-architecture-docs.mjs`.
Expected: all pass. Restore `dist` (see Global Constraints).

```bash
git add backend/prisma backend/src backend/test backend/docs
git commit -m "feat(api): let students review their own answer recordings (SPE-1)"
```

---

### Task 2: Recordings on the result page

**Files:**
- Create: `frontend/components/results/RecordingReview.tsx`
- Create: `frontend/components/results/RecordingReview.test.tsx`
- Modify: `frontend/lib/dashboard-api.ts`, `frontend/lib/query-keys.ts`
- Modify: `frontend/app/results/[submissionId]/page.tsx` and `page.test.tsx`
- Modify: `frontend/docs/FRONTEND_ARCHITECTURE.md` (lines 88 and 393)

**Interfaces:**
- Consumes: the Task 1 route and `AnswerReview` shape.
- Produces:

```ts
// dashboard-api.ts: AnswerReview as in Task 1, using CueCard and DeliveredOption from "@/types/test"
export async function fetchAnswerReview(submissionId: string, answerId: string, signal?: AbortSignal): Promise<AnswerReview>;
// query-keys.ts
answerReview: (submissionId: string, answerId: string) => ["submissions", "answer-review", submissionId, answerId] as const,
// RecordingReview.tsx
export function RecordingReview(props: { submissionId: string; answers: AnswerDetail[]; canReview: boolean }): JSX.Element;
```

- [ ] **Step 1: Write the failing component tests**

Mock `fetchAnswerReview` and `HTMLMediaElement.prototype.play`. Use fake `Date` only (`vi.useFakeTimers({ toFake: ["Date"] })`) for link age.

```tsx
it("loads nothing until a part is opened", …);        // fetchAnswerReview not called; no <video>
it("shows the question and video of the opened part", …);
  // click "Part 2": called once with ("sub-1", "a2", expect.anything()); topic "A memorable trip" and <video src=videoUrl> shown
it("keeps one part open, so the first video stops", …); // open a1 then a2: exactly one <video>, with a2's URL
it("shows the question when the recording is missing", …);
  // videoUrl null: task text and "This recording isn't available." shown; no <video>
it("offers Try again when loading fails", …);
  // first call rejects: role="alert"; click "Try again": called twice, video shown
it("gets a new link and resumes when an old link fails", …);
  // currentTime 12 while playing, clock +300 s, fireEvent.error(video): called twice, new src;
  // after loadedMetadata currentTime is 12 and play was called
it("does not loop when a fresh link fails", …);
  // fireEvent.error straight away: called once; "This recording isn't available." and "Try again" shown
it("does not reload on window focus or reconnect", …);
  // dispatch focus/visibilitychange and online: still called once, same src
it("renews expired question audio without touching the video", …);
  // fireEvent.error(audio): called twice, audio src changed, video src unchanged
it("lists parts without playback when review is not allowed", …); // canReview false: labels shown, no buttons
it("says when nothing was recorded", …); // answers []: "No answers were recorded for this submission."
```

- [ ] **Step 2: Run them and see them fail**

Run in `frontend/`: `npx vitest run components/results/RecordingReview.test.tsx`
Expected: FAIL, the module does not exist.

- [ ] **Step 3: Implement `RecordingReview`**

- A `card` section with heading "Your recordings" (`id="recordings-title"`) and the line "Only you, your two examiners and administrators can watch these."
- Use `components/ui/accordion.tsx`. Its default is one item open, and it unmounts closed panels, which stops the video. Each trigger shows `slotLabel(category)` and the length as `m:ss` using `formatClock` from `QuestionAudioPlayer`.
- The open panel uses `useQuery` with `staleTime: Infinity`, `gcTime: 0`, `retry: false`, `refetchOnWindowFocus: false` and `refetchOnReconnect: false`. Reopening a part therefore gets a fresh link.
- Panel order: `QuestionAudioPlayer` (`compact`), tasks, `CueCardPanel`, `OptionsPanel`, then a native `<video controls playsInline preload="metadata" controlsList="nodownload">` styled like the one in `VideoReviewer`.
- Video errors depend on the link's age (`Date.now() - dataUpdatedAt`). At 240 seconds or more, refetch, then restore the last position and the playing state on `loadedmetadata`. Younger than that, show the unavailable message with "Try again". This makes a loop impossible.
- Pass `QuestionAudioPlayer` a `refreshAudioUrl` that calls `fetchAnswerReview` directly and returns only its `audioUrl`, so the playing video's link does not change.

- [ ] **Step 4: Put it on the page**

- In `page.tsx`, remove the `<aside>` and render `<RecordingReview>` in the main column directly after the status or payment card. Make the layout a single column.
- `canReview` is false for `IN_PROGRESS` and `ABANDONED`, and true otherwise.
- In `page.test.tsx`, add `fetchAnswerReview` to the API mock and replace "lists recorded Answers without any video playback" with:

```tsx
it.each(["AWAITING_PAYMENT", "PAID", "SCORING", "FLAG_REVIEW", "SCORED", "CERTIFIED", "VOIDED"])(
  "lets the student open a recording at %s", …); // the "Part 1 · Task 1A" button exists; no <video> before opening
it("offers no playback for an abandoned test", …); // no "Part 1 · Task 1A" button
```

- [ ] **Step 5: Verify and commit**

Update the two `FRONTEND_ARCHITECTURE.md` lines: the page now plays the owner's recordings on demand, and line 393 also lists the new test file.

Run in `frontend/`: `npm run lint && npm test && npm run build`. From the root: `node scripts/check-architecture-docs.mjs`.
Expected: all pass. Then open the result page in a browser at desktop and phone widths, play a part, and work the list by keyboard.

```bash
git add frontend
git commit -m "feat(results): play recordings beside their questions (SPE-1)"
```

---

### Task 3: Consent, FAQ and product documents

**Files:**
- Modify: `frontend/lib/consent.ts`, `backend/src/service/manifestSubmissionInitialization.service.ts:57`
- Create: `frontend/lib/consent.test.ts`
- Modify: `frontend/app/(landing)/_components/Faq.tsx`
- Modify: `docs/speaknusa-PRD.md`, `CONTEXT.md`, `docs/adr/0022-audited-answer-video-access.md`
- Create: `docs/adr/0023-students-review-their-own-recordings.md`

**Interfaces:**
- Produces: `CONSENT_TEXT_VERSION = "2026-12-23"` in both apps.

- [ ] **Step 1: Write the failing test**

If the two versions differ, no student can start a test, so pin them together.

```ts
it("matches the consent version the backend requires", () => {
  // read ../backend/src/service/manifestSubmissionInitialization.service.ts, resolved from this file
  // capture /CONSENT_TEXT_VERSION = "([^"]+)"/
  expect(captured).toBe(CONSENT_TEXT_VERSION);
  expect(CONSENT_TEXT_VERSION).toBe("2026-12-23");
});
it("tells students they can see their own recordings", () => {
  expect(CONSENT_POINTS.find((p) => p.title === "Who can see it")?.body)
    .toBe("Only you, the Examiners assigned to your test and FluentCheck administrators.");
});
```

- [ ] **Step 2: Run it and see it fail**

Run in `frontend/`: `npx vitest run lib/consent.test.ts`
Expected: FAIL on the version and the text.

- [ ] **Step 3: Change the wording**

- Both `CONSENT_TEXT_VERSION` values and the consent body, exactly as in the test.
- FAQ answer: "Only you, your assigned examiners and administrators, through short-lived signed playback links. Retention holds and purge requests govern how long evidence is kept."

- [ ] **Step 4: Change the documents**

- PRD FR-4.4: "Answer videos are viewable only by the student who recorded them, the 2 **assigned Examiners**, and Admins, via time-limited signed URLs. The student can view them once the test is finished, but not for an `ABANDONED` Submission. Every view is audited."
- PRD FR-9.7, last sentence: "The student can watch their own Answer videos beside each question, at every status after the test is finished (FR-4.4). There is no download control."
- PRD privacy row: "limited to the student who recorded them, the assigned Examiners and Admins".
- `CONTEXT.md`, **Answer video view**: add the owning student as a recipient and remove "The student never receives one after the Assessment."
- ADR 0023 (Accepted): the decision, the reason (self-review while waiting), links issued per opened part, the `STUDENT_REVIEW` context, and the accepted risk of question copying with its two fallbacks. ADR 0022's status becomes "Accepted. The student access rule is superseded by ADR 0023."

- [ ] **Step 5: Verify and commit**

Run in `frontend/`: `npm run lint && npm test`. In `backend/`: `npm run build && npm test`, then restore `dist`.
From the root, `git grep -nE "cannot view them after|never views Answer|never receives (one|an)|Only the Examiners assigned" -- docs frontend backend/src backend/docs CONTEXT.md ':!docs/superpowers'` returns nothing except ADR 0022's history.

```bash
git add frontend backend/src docs CONTEXT.md
git commit -m "docs: tell students they can watch their own recordings (SPE-1)"
```

---

## Release notes

- Release all three tasks together. The database migration runs before the new backend starts.
- Until both apps are on the new consent version, starting a new test fails with `CONSENT_REQUIRED`. Release at a quiet time. Tests already in progress are not affected.
