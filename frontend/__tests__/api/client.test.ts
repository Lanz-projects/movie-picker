import { beforeEach, describe, expect, it, vi } from "vitest";
import { request } from "@/lib/api/client";
import { saveSessionAuth } from "@/lib/storage/sessionStorage";

describe("API client session authentication", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("adds the persisted session token to protected REST requests", async () => {
    saveSessionAuth({
      roomCode: "ABCD",
      userId: 10,
      displayName: "Alice",
      isHost: true,
      sessionToken: "room-token",
      savedAt: Date.now(),
    });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    } as unknown as Response);

    await request("/api/v1/sessions/1/movies", { method: "GET" });

    const [, options] = vi.mocked(global.fetch).mock.calls[0];
    expect(new Headers(options?.headers).get("X-Session-Token")).toBe("room-token");
  });

  it("clears stale credentials and notifies the session provider on authenticated 401", async () => {
    saveSessionAuth({
      roomCode: "ABCD",
      userId: 10,
      displayName: "Alice",
      isHost: true,
      sessionToken: "expired-token",
      savedAt: Date.now(),
    });
    const invalidAuth = vi.fn();
    window.addEventListener("session-auth-invalid", invalidAuth);
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ message: "Invalid session authentication token" }),
    } as unknown as Response);

    await expect(request("/api/v1/sessions/1/movies")).rejects.toThrow(
      "Invalid session authentication token"
    );

    expect(sessionStorage.getItem("movie_picker_session_auth")).toBeNull();
    expect(invalidAuth).toHaveBeenCalledTimes(1);
    window.removeEventListener("session-auth-invalid", invalidAuth);
  });

  it("does not clear newer credentials when an older request returns 401", async () => {
    saveSessionAuth({
      roomCode: "OLD1",
      userId: 10,
      displayName: "Alice",
      isHost: true,
      sessionToken: "old-token",
      savedAt: Date.now(),
    });
    let resolveFetch!: (response: Response) => void;
    global.fetch = vi.fn().mockImplementation(() => new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    }));
    const invalidAuth = vi.fn();
    window.addEventListener("session-auth-invalid", invalidAuth);

    const pendingRequest = request("/api/v1/sessions/1/movies");
    saveSessionAuth({
      roomCode: "NEW2",
      userId: 22,
      displayName: "Bob",
      isHost: false,
      sessionToken: "new-token",
      savedAt: Date.now(),
    });
    resolveFetch({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ message: "Invalid session authentication token" }),
    } as unknown as Response);

    await expect(pendingRequest).rejects.toThrow("Invalid session authentication token");

    expect(JSON.parse(sessionStorage.getItem("movie_picker_session_auth") || "{}")).toMatchObject({
      roomCode: "NEW2",
      userId: 22,
      sessionToken: "new-token",
    });
    expect(invalidAuth).not.toHaveBeenCalled();
    window.removeEventListener("session-auth-invalid", invalidAuth);
  });
});
