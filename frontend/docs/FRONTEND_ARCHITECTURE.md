# FluentCheck frontend architecture

Status: current-state inventory, reviewed 2026-09-02.

This document describes the Next.js App Router application as it exists in
this repository. Source code and focused tests are authoritative. A statement
marked Planned or Compatibility is not a claim about a live user path.

## 1. Boundary and runtime

The frontend is a Next.js App Router application using React, TypeScript,
Tailwind CSS, browser MediaRecorder APIs, and native fetch. Server-rendered
and client-rendered files are mixed intentionally: pages establish route
boundaries, while recording, session queries, and interactive forms are
client-side features.

frontend/next.config.ts rewrites /backend-api/:path* to the configured backend
URL under /api. The default backend is local development on port 5001; the
production compose file sets BACKEND_URL to the internal http://backend:5001.
The rewrite is the browser boundary; frontend API modules should use relative
/backend-api paths and credentialed fetch.

The backend owns authentication, manifest selection, upload verification,
payment, Examiner assignment, scoring, and Submission status. The frontend
owns navigation, browser permissions, recording, upload orchestration, and
presentation of server state. It does not decide whether an Answer is
verified or whether a Submission is complete.

## 2. Source map

| Area | Current source |
| --- | --- |
| Root layout, authenticated start coordinator, route styling, and brand tokens | frontend/app/layout.tsx, frontend/components/providers/AssessmentStartProvider.tsx, frontend/app/globals.css |
| Backend fetch boundary and errors | frontend/lib/api.ts |
| Session query and redirect boundary | frontend/hooks/useSession.ts, frontend/lib/auth.ts |
| Authentication forms and OAuth | frontend/components/auth, frontend/lib/google-auth.ts |
| Dashboard and Submission display | frontend/app/dashboard/page.tsx, frontend/lib/dashboard-api.ts |
| Assessment initialization and start intent | frontend/lib/test-initialization.ts, frontend/lib/assessment-start-intent.ts, frontend/lib/test-api.ts |
| Recording state and browser media | frontend/hooks/useRecording.ts, frontend/hooks/useMediaDevices.ts, frontend/components/hardware/CameraMicPermissionModal.tsx, frontend/lib/recording-state-machine.ts |
| Direct upload orchestration | frontend/lib/upload-api.ts, frontend/lib/recording-upload-state.ts |
| Examiner experience | frontend/app/examiner/assignments/[assignmentId]/page.tsx, frontend/lib/examiner-api.ts, frontend/components/examiner |
| Administrator experience | frontend/app/admin, frontend/components/admin, frontend/lib/admin-api.ts, frontend/lib/question-form.ts |
| Results presentation | frontend/app/results/[submissionId]/page.tsx, frontend/components/results |
| Shared UI | frontend/components/layout, frontend/components/ui |

There is no frontend contexts directory in the current tree. Session state is
provided by a TanStack Query hook, local component state, and URL/navigation
state.

## 3. Page inventory

The following markers are checked against frontend/app/**/page.tsx by
scripts/check-architecture-docs.mjs.

<!-- page: / | source=frontend/app/(landing)/page.tsx -->
| Route | Current behavior |
| --- | --- |
| / | Landing page with brand content and authentication actions. |

<!-- page: /login | source=frontend/app/(auth)/login/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /login | Local login form and optional Google OAuth entry point. |

<!-- page: /signup | source=frontend/app/(auth)/signup/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /signup | Local account registration form. |

<!-- page: /dashboard | source=frontend/app/dashboard/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /dashboard | Authenticated dashboard with bounded cursor-paginated Submission history, summary fields, and status navigation. |

<!-- page: /profile | source=frontend/app/profile/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /profile | Authenticated account/profile view. |

<!-- page: /test/[testId] | source=frontend/app/test/[testId]/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /test/[testId] | Manifest-backed Assessment recording experience gated by coordinator-owned live camera and microphone capture; the route parameter is navigation context, not a test-definition lookup key. |

<!-- page: /results/[submissionId] | source=frontend/app/results/[submissionId]/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /results/[submissionId] | Submission result and score presentation for the selected Submission. Once recording is finished, RecordingReview lists the recorded Answers by slot and plays one at a time beside its delivered question. Opening a part requests one audited video URL; an expired URL is renewed in place. An abandoned Submission lists its parts without playback. |

<!-- page: /admin | source=frontend/app/admin/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /admin | Administrator overview with stats, review queues (open flags, payment reconciliation, assignment-ready Submissions) and the examiner workload table. |

<!-- page: /admin/flags | source=frontend/app/admin/flags/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /admin/flags | Open technical-failure, camera-drop and integrity flags with every Answer video of the Submission in slot order (lazy-loaded via LazyAnswerMedia, prompt snapshot summary, flagged Answer highlighted with its mm:ss timestamp) as evidence; the Admin confirms (voids the Submission, grants one free retake) or dismisses with a note. |

<!-- page: /admin/questions | source=frontend/app/admin/questions/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /admin/questions | Administrator Test Set readiness (Draft or Deliverable per slot), Test Set creation, and Question and prompt-audio management per Test Set slot, including the Part 2 cue card and Part 3 options with icon upload (QuestionContentEditor). |

<!-- page: /admin/settings | source=frontend/app/admin/settings/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /admin/settings | Administrator application-settings view. |

<!-- page: /admin/submissions | source=frontend/app/admin/submissions/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /admin/submissions | Administrator Submission list and assignment operations. |

<!-- page: /admin/submissions/[submissionId] | source=frontend/app/admin/submissions/[submissionId]/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /admin/submissions/[submissionId] | Administrator detail, evidence, and assignment recovery view; audited payment waiver while the Submission is AWAITING_PAYMENT; reassignment of assignments the backend marks reassignable, with reassignment history and "Waived by" audit text. |

<!-- page: /admin/users | source=frontend/app/admin/users/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /admin/users | Administrator user and role management; capability-removing changes preview open Examiner assignments and require distinct replacement selections before apply. |

<!-- page: /examiner/assignments/[assignmentId] | source=frontend/app/examiner/assignments/[assignmentId]/page.tsx -->
| Route | Current behavior |
| --- | --- |
| /examiner/assignments/[assignmentId] | Examiner review of all Answer videos in slot order with their Delivered prompt snapshot, draft scoring, finalization, and raising an integrity concern (Answer, timestamp, note). While `paused` (an open flag) a banner shows and saving/completing is disabled; videos stay viewable. |

The current tree also contains layouts, loading UI, not-found UI, and static
assets. They are documented in the source map where they define behavior but
are not counted as page routes.

## 4. Session and API behavior

frontend/lib/api.ts is the single low-level request helper. It sends browser
credentials, parses the JSON API contract, exposes ApiError for failed
responses, and redirects an expired unauthenticated browser session on 401.
It does not attach a Bearer token.

frontend/hooks/useSession.ts queries GET /auth/me through the rewrite. A
required-session page redirects an absent session to /login. The server's
httpOnly cookie is the authority; the frontend does not store a JWT in
localStorage or sessionStorage.

The dashboard history request uses GET /submissions with a bounded `limit`
(the browser default is 10) and an opaque `cursor` for the next page. The
response contains summary fields and pagination metadata; the dashboard keeps
the cursor stack for Previous/Next navigation. Full Answer and Score
collections remain behind the Submission detail route.

The higher-level modules are deliberately grouped by feature. Administrator
review queues and examiner workload are read from GET /admin/queues and
GET /admin/examiners; the examiner list reads the backend `{ items }` envelope.
Admin query keys live under the `["admin"]` prefix (for example
queryKeys.adminQueues and queryKeys.adminExaminers), and admin mutations
invalidate that prefix.

| Module | Responsibility |
| --- | --- |
| frontend/lib/auth.ts | Auth request helpers and account response types. |
| frontend/lib/google-auth.ts | Google OAuth start/error handling. |
| frontend/lib/dashboard-api.ts | Bounded dashboard Submission summary pages, cursor navigation, and detail/status queries. |
| frontend/lib/test-initialization.ts | Idempotent manifest initialization, typed conflict recovery, and resume mapping. |
| frontend/lib/test-api.ts | Submission lifecycle requests plus transitional question helpers. |
| frontend/lib/upload-api.ts | Presign, direct PUT, and confirmation requests. |
| frontend/lib/question-audio-api.ts | Administrator prompt-audio requests. |
| frontend/lib/examiner-api.ts | Examiner assignment, media, score, and finalization requests. |
| frontend/lib/admin-api.ts | Administrator users, settings, Test Sets, questions, Submissions, assignments, payment waiver, assignment reassignment, review queues, and examiner workload. |
| frontend/lib/assessment-slots.ts | The five delivery slots, their labels and default timings, and the Test Set display label. |

There are no current frontend endpoints for /api/results, /auth/profile,
/auth/password, or a separate test-definition service. Result data is loaded
for a Submission through the current dashboard/result helpers.

## 5. Assessment initialization and recording

The active student experience is an Assessment: one selected Question from each
Required category and one recorded Answer for each. The page displays the
manifest entries returned by POST /submissions and does not build a question
set from a client-side test definition.

The authenticated AssessmentStartProvider owns one Capture stream and the
current student's Assessment start intent across the dashboard permission UI
and the test route. Clicking "Start your assessment" is the explicit user
action that consents to capture: the dashboard requests camera and microphone
access automatically (earlier Submissions still in payment or scoring never
block a new start), and the test route re-requests
automatically at its media gate without a separate enable button.
test-initialization.ts stores a `{studentId, key}` intent in per-tab
sessionStorage, sends the key as
Idempotency-Key, maps manifest entries to prompt display data, resumes an
Active Submission after an active-submission conflict, and rotates the key
once for a closed or foreign intent. A resume uses server-stored snapshots and
already-uploaded entry identities.

The coordinator treats live camera and microphone tracks as the readiness
authority. Device enumeration and the optional microphone level monitor are
informational; their failure does not invalidate capture. A recorder error,
camera or microphone loss, or a browser `offline` event while recording ends
the take with the timeslice chunks captured so far. That partial (possibly
empty) take is uploaded with a `technicalFailure` (`CAMERA_DROP` or
`TECHNICAL_FAILURE` plus a reason) on upload confirmation; the server flags the
Answer and sends the Submission to flag review. Takes under 2 seconds or 8 KB
are uploaded and flagged the same way, never re-recorded. Device loss during
preparation does not pause the slot: recording still starts on time and yields
an empty flagged take if a device is missing. An explicit abandon action calls
the server lifecycle endpoint, clears the start intent, and releases the stream.

For a real (not practice) Submission the page posts a heartbeat every 15
seconds with an 8-second timeout. Any network failure, timeout, 5xx, or
`offline` event shows "Connection lost — reconnecting", pauses preparation, and
retries every 4 seconds. A take that is recording keeps going until the loss is
confirmed by three consecutive failed heartbeats or the browser reporting
offline; it is then ended and flagged as above, not replayed. On success the page resumes the next unfinished slot with full
preparation time. A 409 or 404 shows "This Assessment has ended". `pagehide`
and unmount (client navigation away) send the abandon request with
`navigator.sendBeacon` (fetch `keepalive` fallback) and clear the start
intent, so returning to the test route starts a new Assessment. While a take
records or an upload is pending or has failed, `beforeunload` shows the
browser's leave prompt without touching the devices, so a student who chooses
to stay keeps recording; `pagehide` releases the camera and microphone.

The test page and its layout coordinate these visible phases:

1. Loading or resuming a Submission.
2. Requesting camera/microphone access automatically from the student's start action.
3. Showing prompt audio and the webcam preview.
4. Recording one response with MediaRecorder.
5. Stopping and preparing the recorded Blob.
6. Uploading and verifying the Answer.
7. Saving and flagging partial, short or device-lost takes instead of re-recording them.
8. Advancing only after server confirmation, then completing or explicitly abandoning the Submission.
9. Pausing on connection loss and resuming the next unfinished slot after a successful heartbeat.

The dynamic testId segment is retained for navigation compatibility. Current
initialization is keyed by the server-created Submission and manifest, not by
an ID embedded in the URL.

## 6. Direct-to-R2 recording upload

The browser upload sequence is:

1. upload-api.ts requests a presigned URL for the current manifest entry.
2. The browser sends the Blob directly to R2 with PUT, the declared
   Content-Type and `If-None-Match: *`. A 412 means this link's bytes are
   already stored, so the browser goes on to confirm.
3. The browser calls the backend confirmation endpoint.
4. The UI marks the entry uploaded only after that confirmation succeeds.

The frontend does not stream video through Express, construct a FormData
request for the answer bytes, or treat a local Blob as proof that the object
is durable. The backend independently HEADs the object and binds verification
evidence to the Answer.

Each take stays in memory until verified. An upload is tried three times in the
background while the Assessment advances; after that the entry shows an error
with a Retry upload action, and a browser `online` event retries it
automatically. Takes are not persisted across a page reload, so a failed upload
keeps the leave prompt up and the Leave action disabled until it succeeds.

The backend's current media contract accepts video/webm, video/mp4, or
video/quicktime and enforces an answer limit of 100 MB. Any browser-side
feedback is only advisory; server-side R2 inspection remains authoritative.

## 7. Submission lifecycle shown by the UI

| Server state | Frontend meaning |
| --- | --- |
| IN_PROGRESS | The student can resume recording and uploading manifest entries. |
| AWAITING_PAYMENT | Recording is complete and payment is still required; provider payment behavior is backend-owned. An Administrator can record an audited payment waiver instead, which the backend applies. |
| PAID | Payment is validated; Examiner assignment is a separate backend transition. |
| SCORING | The Submission is in the two-Examiner scoring process. |
| FLAG_REVIEW | An open flag pauses both Examiner assignments; the Examiner dashboard shows "Paused" and scoring actions are disabled until an Admin dismisses or confirms the flag. |
| VOIDED | An Admin confirmed a flag; the Submission is never scored and the student gets one free retake. |
| SCORED | Both Examiner assignments have been finalized and scores can be displayed. |
| ABANDONED | The student left the open attempt permanently. |
| CERTIFIED | Read/display compatibility for schema-supported data; current code has no issuance path. |

The completion request is sent only after the visible entries have successful
upload confirmation. The backend still checks exactly one verified Answer per
manifest entry, so UI state is never the source of completion truth.

Dashboard and result components render status-aware data. They do not create
certificates or advance a Submission to CERTIFIED. If a future certificate
flow is implemented, its API and status behavior must be documented as a
separate current flow.

## 8. Major components and hooks

### Layout and account

Header, AccountMenu, Wordmark, Footer, and LandingAuthActions provide the
shared shell and account navigation. Auth forms are LoginForm, SignupForm,
GoogleAuthButton, and GoogleAuthError. CameraMicPermissionModal presents the
hardware readiness check (preview, device status, mic monitor) and requests
browser permission automatically once the student starts an assessment.

### Assessment and media

PromptDisplay presents the manifest prompt and timing, including the Part 2
cue card and the four Part 3 options (text with icon, with the instruction to
choose ONE). RecordingTimer and
WebcamPreview support the active recording state. QuestionAudioPlayer presents
prompt audio. VideoPlayer and LazyAnswerMedia present stored answer media in
examiner/admin views only; RecordingReview presents the student's own on the
result page. Answer video URLs are signed, time-limited and audited by the
backend on every issuance.

### Examiner and results

AssignmentList lists assignments. VideoReviewer presents the current Answer
video with its Delivered prompt snapshot (slot label, prompt audio, tasks, and
the Part 2 cue card / Part 3 options via PromptDisplay's CueCardPanel and
OptionsPanel), a technical-failure note, and the "Raise integrity concern"
form (timestamp defaults to the video's current second). ScoringPanel edits
and submits score drafts and is disabled while the assignment is paused. ScoreCard,
RubricBreakdownView, and ScaleAwareScoreDisplay render score information
without reimplementing backend scoring decisions.

### Administrator and shared UI

AudioUploadButton and AudioUploadBadge support prompt-audio administration.
The admin pages use the admin API modules and shared Table, Form, Dialog,
Select, Badge, Progress, and related UI primitives. BandGauge, Stamp, and
submission-status primitives provide domain-specific presentation.

AdminQueues and ExaminerWorkload render on /admin. AdminQueues lists open
flags with a link to /admin/flags, a read-only payment reconciliation queue
with a label per reason, and unassigned assignment-ready Submissions with an
Assign action. ExaminerWorkload shows active Examiners with their open
assignment counts. On the Submission detail page, WaivePaymentPanel (shown
while AWAITING_PAYMENT) requires a reason, and ReassignAssignmentForm lets the
Administrator choose an Examiner not already on the Submission and give a
reason. Both mutations are backend-enforced; the components only present them.

### Hooks and state machines

useCountdown controls timed prompt display. useMediaDevices owns camera and
microphone setup. useRecording owns MediaRecorder lifecycle. useSession owns
the authenticated account query. useSubmissionStatusPolling refreshes server
status where a page needs it.

recording-state-machine.ts and recording-upload-state.ts keep recording and
upload transitions explicit and testable. They do not replace server
validation.

## 9. Styling, accessibility, and failure behavior

The global style boundary is frontend/app/globals.css. Shared UI primitives
are themed by the current FluentCheck brand tokens. Pages should compose the
existing primitives and preserve responsive layouts rather than introduce a
second component system.

Recording controls expose visible state, prompt audio has a dedicated player,
and media playback is lazy where appropriate. Permission, upload, and API
errors are surfaced to the user instead of silently advancing the flow.

An expired session is returned to login by the API boundary. A failed upload
does not mark an Answer complete. A server-side assessment-unavailable
response is an initialization failure that can be retried; it is not a
client-side empty test.

A failed background refresh never replaces a loaded page, because that would
discard unsaved input. TanStack Query keeps data when a refetch fails but also
sets isError, so gate full error screens on missing data or isLoadingError, not
on isError. The Examiner assignment page is stricter: a 403 or 404 on refresh
means the assignment is no longer theirs, and closes the page.

## 10. Compatibility and planned behavior

frontend/lib/test-api.ts retains legacy question-fetch helpers for
compatibility with the administrator/transitional backend routes. They are
not the primary student delivery path. The manifest initialization module is
the current path and should remain the reference for new work.

The following are not current frontend behavior: localStorage Bearer
authentication, an AuthContext or TestContext directory, a useConnectivity
hook, an /api/results endpoint, server-buffered FormData uploads, or an
automatic upload retry queue. They may be future design ideas only if
explicitly reintroduced and tested.

Certificate issuance is Planned from this frontend's perspective because the
current backend exposes no issuance operation. A future payment UI is also
backend-contract dependent; documentation must name the actual route and
state behavior when it is implemented.

## 11. Verification map

Focused tests that protect the current frontend contracts include:

| Contract | Focused tests |
| --- | --- |
| Session and API boundary | frontend/hooks/useSession.test.tsx; implementation: frontend/lib/api.ts, frontend/lib/auth.ts |
| Manifest initialization and resume | frontend/lib/test-initialization.test.ts |
| Recording transitions | frontend/lib/recording-state-machine.test.ts, frontend/hooks/useRecording.test.tsx, frontend/app/test/[testId]/page.test.tsx |
| Upload transitions | frontend/lib/recording-upload-state.test.ts, frontend/lib/rate-limit-flow.test.ts, frontend/app/test/[testId]/page.test.tsx |
| Media readiness and coordinator ownership | frontend/hooks/useMediaDevices.test.tsx, frontend/components/hardware/CameraMicPermissionModal.test.tsx, frontend/app/test/[testId]/page.test.tsx |
| Media and examiner presentation | frontend/components/media/LazyAnswerMedia.test.tsx, frontend/components/examiner/VideoReviewer.test.tsx (prompt snapshot, integrity concern, paused scoring) |
| Answer video access | frontend/app/admin/flags/page.test.tsx, frontend/app/results/[submissionId]/page.test.tsx, frontend/components/results/RecordingReview.test.tsx |
| Auth controls | frontend/components/auth/AuthForms.test.tsx, frontend/components/auth/GoogleAuthButton.test.tsx |
| Dashboard/admin routes | frontend/app/dashboard/page.test.tsx, frontend/lib/dashboard-api.test.ts, frontend/app/admin/questions/page.test.tsx, frontend/app/admin/submissions/[submissionId]/page.test.tsx |

Run the dependency-free page/route inventory check with
node scripts/check-architecture-docs.mjs. Review procedure and the
source-change gate are in docs/agents/architecture-docs.md.
