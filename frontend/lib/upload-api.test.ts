import { beforeEach, describe, expect, it, vi } from "vitest";
import { uploadToR2 } from "@/lib/upload-api";

const fetchMock = vi.fn<typeof fetch>();
const URL = "https://storage.example/object";

function sentHeaders() {
  return new Headers(fetchMock.mock.calls[0][1]?.headers);
}

describe("uploadToR2", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("asks storage to refuse overwrites for a write-once upload", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));

    await uploadToR2(URL, new Blob(["take"], { type: "video/webm" }), { writeOnce: true });

    expect(sentHeaders().get("If-None-Match")).toBe("*");
  });

  it("treats 412 on a write-once upload as already stored", async () => {
    fetchMock.mockResolvedValueOnce(new Response("PreconditionFailed", { status: 412 }));

    await expect(
      uploadToR2(URL, new Blob(["take"], { type: "video/webm" }), { writeOnce: true }),
    ).resolves.toBeUndefined();
  });

  it("still fails a write-once upload on other storage errors", async () => {
    fetchMock.mockResolvedValueOnce(new Response("SignatureDoesNotMatch", { status: 403 }));

    await expect(
      uploadToR2(URL, new Blob(["take"], { type: "video/webm" }), { writeOnce: true }),
    ).rejects.toThrow("Upload to R2 failed (403)");
  });

  it("leaves other uploads overwritable, because prompt audio reuses its key", async () => {
    fetchMock.mockResolvedValueOnce(new Response("PreconditionFailed", { status: 412 }));

    await expect(uploadToR2(URL, new Blob(["audio"], { type: "audio/webm" }))).rejects.toThrow(
      "Upload to R2 failed (412)",
    );
    expect(sentHeaders().has("If-None-Match")).toBe(false);
  });
});
