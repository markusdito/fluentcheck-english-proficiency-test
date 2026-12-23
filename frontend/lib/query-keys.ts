export const queryKeys = {
  session: ["session"] as const,
  studentDashboard: (params: { limit: number; cursor?: string }) =>
    ["dashboard", "student", params] as const,
  examinerAssignments: ["assignments", "examiner"] as const,
  examinerAssignment: (assignmentId: string) =>
    ["assignments", "examiner", assignmentId] as const,
  submissionDetail: (submissionId: string) =>
    ["submissions", "detail", submissionId] as const,
  answerReview: (submissionId: string, answerId: string) =>
    ["submissions", "answer-review", submissionId, answerId] as const,
  submissionStatus: (submissionId: string) =>
    ["submissions", "status", submissionId] as const,
  adminStats: ["admin", "stats"] as const,
  adminUsers: (params: { page: number; role?: string; q?: string }) =>
    ["admin", "users", params] as const,
  roleTransitionPreview: (userId: string, role: string) =>
    ["admin", "role-transition-preview", userId, role] as const,
  adminSubmissions: (params: { page: number; limit: number; status?: string }) =>
    ["admin", "submissions", params] as const,
  adminSubmission: (submissionId: string) =>
    ["admin", "submissions", "detail", submissionId] as const,
  adminQuestions: ["admin", "questions"] as const,
  adminTestSets: ["admin", "test-sets"] as const,
  adminSettings: ["admin", "settings"] as const,
  adminFlags: ["admin", "flags"] as const,
  adminQueues: ["admin", "queues"] as const,
  adminExaminers: ["admin", "examiners"] as const,
} as const;
