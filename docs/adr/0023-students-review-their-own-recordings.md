# Students review their own recordings

Status: Accepted. Supersedes the student access rule in ADR-0022.

PRD FR-4.4, FR-9.7 and SPE-1: students wait for payment, review and scoring with nothing to look at. They should be able to review how they answered while they wait. ADR-0022 barred them from their own Answer videos without recording a reason.

## Decision

- `GET /api/submissions/:id/answers/:answerId/review` returns one Answer's delivered question and a signed video URL to the student who owns the Submission.
- It works once recording is finished: `AWAITING_PAYMENT`, `PAID`, `SCORING`, `FLAG_REVIEW`, `SCORED`, `CERTIFIED` and `VOIDED`. `IN_PROGRESS`, `ABANDONED`, non-`RETAINED` and unowned Submissions all return the same 404.
- URLs still come only from `issueAnswerVideoUrl` (300 seconds, one `AnswerMediaViewEvent` each), with the context `STUDENT_REVIEW`.
- The result page requests a URL when the student opens a part. The Submission detail still issues none.
- The consent text names the student as a viewer. Recordings made under the earlier text are included, because the only new viewer is the person in the recording.

## Considered Options

- **Sign all five URLs with the Submission detail.** Rejected: they expire on an open page, and videos nobody opened would be audited as viewed.
- **Show the part name without the question.** Rejected: it protects the Test Sets better but makes the review much less useful.
- **Show the question only once scored.** Rejected: it is missing during the wait, which is when students need it.

## Consequences

- Accepted risk: a student can reach `AWAITING_PAYMENT` without paying and copy the questions, and a retake can land on the same Test Set. If scores start to look inflated, avoid repeating a Test Set on retake (PRD §11 open question 1) or show the question only after scoring.
- The frontend and backend consent versions must be released together. Until they match, starting an Assessment fails with `CONSENT_REQUIRED`.
