import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CONSENT_POINTS, CONSENT_TEXT_VERSION } from "./consent";

const BACKEND_SOURCE = path.resolve(
  import.meta.dirname,
  "../../backend/src/service/manifestSubmissionInitialization.service.ts",
);

describe("recording consent", () => {
  // The backend refuses to start a test for any other version, so a mismatch
  // would lock every student out.
  it("matches the consent version the backend requires", () => {
    const required = /CONSENT_TEXT_VERSION = "([^"]+)"/.exec(readFileSync(BACKEND_SOURCE, "utf8"))?.[1];
    expect(required).toBe(CONSENT_TEXT_VERSION);
    expect(CONSENT_TEXT_VERSION).toBe("2026-12-23");
  });

  it("tells students they can see their own recordings", () => {
    expect(CONSENT_POINTS.find((point) => point.title === "Who can see it")?.body).toBe(
      "Only you, the Examiners assigned to your test and FluentCheck administrators.",
    );
  });
});
