# Students review their own recordings

Linear: SPE-1. Status: approved 2026-12-23.

## Why

Students wait for payment, review and scoring with nothing to look at. They should be able to review how they answered while they wait for the result.

This reverses a rule. PRD FR-4.4, PRD FR-9.7 and ADR 0022 say the student cannot view Answer videos after the test. None of them gives a reason.

## Goals

- A student can play each of their own Answer videos on the result page, next to the question they were asked.
- It works at every status after the test is finished: `AWAITING_PAYMENT`, `PAID`, `SCORING`, `FLAG_REVIEW`, `SCORED`, `CERTIFIED` and `VOIDED`.

## Non-goals

- `IN_PROGRESS` and `ABANDONED` Submissions. An abandoned test never gets a result, and the dashboard does not open it.
- A download button, sharing, or re-recording.
- Any change to how long recordings are kept.

## Must not happen

- Anyone other than the owner gets a video through the student route.
- A video link is issued without an audit record.
- The consent text says something different from what the product does.

## What the student sees

"Your recordings" moves from the side column to the main column, below the status or payment card. Parts are listed in test order. One part is open at a time, and all start closed.

    Your recordings
    Only you, your two examiners and administrators can watch these.

    v Part 1 · Task 1A                    0:28
        Question audio, question text
        [            video            ]
    > Part 1 · Task 1B                    0:30
    > Part 2                              1:27

- An open part shows what that part has: question audio, question text, topic card (Part 2), options (Part 3), then the video.
- If the recording is missing or has been deleted, the question still shows, with "This recording isn't available."
- If loading fails, the part shows an error with a "Try again" button. The rest of the page keeps working.
- If a link expires while the student is watching, the page gets a new one and continues from the same position.
- The list works by keyboard and on phones.

## How it works

- New route: `GET /api/submissions/:id/answers/:answerId/review`. It returns the question content, a question audio link and a video link for one Answer.
- The page calls it when a part is opened. Page load issues no video links.
- It allows the owner only, at the statuses above, and only while the Submission is `RETAINED`. Anything else gets the same 404, so it does not reveal whether a Submission exists.
- Video links still come only from `issueAnswerVideoUrl`: 300 seconds, one `AnswerMediaViewEvent` per link. A new audit context, `STUDENT_REVIEW`, needs a migration.
- Question content comes from the delivered prompt snapshot, so it matches what the student was asked even if the question was edited later. Submissions from before snapshots use the same fallback as the Examiner screen.
- `GET /api/submissions/:id` still returns no video links.

## Wording and documents to change

- Consent text, "Who can see it": "Only you, the Examiners assigned to your test and FluentCheck administrators." This needs a new consent version in the frontend and the backend, released together.
- Landing page FAQ, "Who can see my recordings?", and the line on the result page.
- PRD FR-4.4, FR-9.7 and the privacy row; the "Answer video view" entry in `CONTEXT.md`; both architecture documents.
- A new ADR that replaces the student rule in ADR 0022 and records the reason.

Recordings made under the old consent text are included. The only new viewer is the person in the recording.

## Approaches

**Where it goes**

- **On the result page, one part open at a time (chosen).** No extra page to find, and it works on phones. The page gets longer.
- A separate "Review my answers" page. More room, but an extra click and another page to maintain.

**What appears beside the video**

- **The full question (chosen).** The most useful way to review an answer.
- Part name only, or the question only after scoring. Both protect the question sets better, but make the review less useful during the wait.

**When links are created (builder's call)**

- **When a part is opened (chosen).** Links are fresh, and the audit log records only parts that were opened.
- All five on page load, as the Examiner screen does. Less code, but links expire on an open page and unopened videos are logged as viewed.

## Accepted risk

Test Sets A–F are a small pool and a retake can land on the same set. Students can reach `AWAITING_PAYMENT` without paying, so they can read and copy questions for free. If scores start to look inflated, options are to avoid repeating a set on retake (PRD §11, question 1) or to show the question only after scoring.

## Tests

- The owner can open an Answer at each allowed status, and each link writes one `STUDENT_REVIEW` audit record.
- Another student, an `IN_PROGRESS` or `ABANDONED` Submission, a quarantined Submission, and an Answer from a different Submission all get 404 and write no audit record.
- The existing test that the student never receives a video link changes to: the submission detail issues none.
- Result page: nothing loads until a part is opened, only one part is open at a time, and the missing, failed and expired cases behave as described.

## Left to the builder

Component structure, the exact styling within the existing result page look, and how the shared question-loading code is split between the Examiner and student routes.
