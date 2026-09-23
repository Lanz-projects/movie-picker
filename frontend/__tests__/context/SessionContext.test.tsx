import { renderHook, act, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SessionProvider, useSession } from "@/context/SessionContext";
import * as api from "@/lib/api";
import { stompService } from "@/lib/websocket";
import type {
  SessionResponse,
  VotingProgressResponse,
  SessionResultsResponse,
  RoomProgressEvent,
} from "@/types";

// Mock API and WebSocket
vi.mock("@/lib/api");
vi.mock("@/lib/websocket", () => {
  return {
    stompService: {
      connect: vi.fn(({ onConnect }: { onConnect?: () => void }) => {
        onConnect?.();
      }),
      disconnect: vi.fn(),
      isConnected: vi.fn().mockReturnValue(true),
      subscribeToRoom: vi.fn().mockReturnValue(vi.fn()),
      subscribeToResults: vi.fn().mockReturnValue(vi.fn()),
      publishVote: vi.fn(),
      registerPresence: vi.fn(),
    },
  };
});

describe("SessionContext & useSession Hook", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <SessionProvider>{children}</SessionProvider>
  );

  it("initializes with default SETUP stage and empty session", () => {
    const { result } = renderHook(() => useSession(), { wrapper });

    expect(result.current.stage).toBe("SETUP");
    expect(result.current.session).toBeNull();
    expect(result.current.currentUser).toBeNull();
    expect(result.current.isHost).toBe(false);
    expect(result.current.myDeckSelection).toEqual([]);
  });

  it("createRoom creates room, sets host, connects websocket, and transitions to LOBBY", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    expect(api.createSession).toHaveBeenCalledWith({
      hostName: "Alice",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
    });
    expect(result.current.session?.roomCode).toBe("MVE8");
    expect(result.current.currentUser?.displayName).toBe("Alice");
    expect(result.current.isHost).toBe(true);
    expect(result.current.stage).toBe("LOBBY");
    expect(stompService.connect).toHaveBeenCalled();
  });

  it("createRoom persists the token returned by the backend", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      currentSessionToken: "host-session-token",
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };
    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => result.current.createRoom("Alice"));

    expect(JSON.parse(sessionStorage.getItem("movie_picker_session_auth") || "{}").sessionToken)
      .toBe("host-session-token");
  });

  it("joinRoom joins existing room, sets guest role, and transitions to LOBBY", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.joinSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.joinRoom("MVE8", "Bob");
    });

    expect(api.joinSession).toHaveBeenCalledWith({
      roomCode: "MVE8",
      displayName: "Bob",
    });
    expect(result.current.currentUser?.displayName).toBe("Bob");
    expect(result.current.isHost).toBe(false);
    expect(result.current.stage).toBe("LOBBY");
  });

  it("clears interactive room state when a protected request reports stale auth", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      currentSessionToken: "host-session-token",
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };
    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });
    act(() => window.dispatchEvent(new Event("session-auth-invalid")));

    expect(result.current.session).toBeNull();
    expect(result.current.currentUser).toBeNull();
    expect(result.current.stage).toBe("SETUP");
    expect(result.current.error).toMatch(/room access expired/i);
    expect(stompService.disconnect).toHaveBeenCalled();
  });

  it("does not restore a room from a rehydrate request after auth is invalidated", async () => {
    let resolveSession!: (value: SessionResponse) => void;
    vi.mocked(api.getSessionByRoomCode).mockImplementation(() => new Promise((resolve) => {
      resolveSession = resolve;
    }));
    sessionStorage.setItem("movie_picker_session_auth", JSON.stringify({
      roomCode: "MVE8",
      userId: 10,
      displayName: "Alice",
      isHost: true,
      sessionToken: "expired-token",
      savedAt: Date.now(),
    }));

    const { result } = renderHook(() => useSession(), { wrapper });
    await waitFor(() => expect(api.getSessionByRoomCode).toHaveBeenCalled());

    act(() => {
      sessionStorage.removeItem("movie_picker_session_auth");
      window.dispatchEvent(new Event("session-auth-invalid"));
    });
    await act(async () => resolveSession({
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    }));

    expect(result.current.session).toBeNull();
    expect(result.current.stage).toBe("SETUP");
    expect(result.current.isRehydrating).toBe(false);
    expect(sessionStorage.getItem("movie_picker_session_auth")).toBeNull();
  });

  it("rejects legacy stored room identities without a session token", async () => {
    sessionStorage.setItem("movie_picker_session_auth", JSON.stringify({
      roomCode: "MVE8",
      userId: 10,
      displayName: "Alice",
      isHost: true,
      savedAt: Date.now(),
    }));

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => expect(result.current.error).toMatch(/room access expired/i));

    expect(api.getSessionByRoomCode).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("movie_picker_session_auth")).toBeNull();
    expect(result.current.session).toBeNull();
    expect(result.current.stage).toBe("SETUP");
  });

  it("joinRoom persists the token returned by the backend", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      currentSessionToken: "guest-session-token",
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };
    vi.mocked(api.joinSession).mockResolvedValue(mockSession);
    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => result.current.joinRoom("MVE8", "Bob"));

    expect(JSON.parse(sessionStorage.getItem("movie_picker_session_auth") || "{}").sessionToken)
      .toBe("guest-session-token");
  });

  it("joinRoom throws error and sets error state if joined user is missing from session users", async () => {
    const mockSessionWithoutUser: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.joinSession).mockResolvedValue(mockSessionWithoutUser);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await expect(result.current.joinRoom("MVE8", "Bob")).rejects.toThrow(
        "Joined room, but user details were not found in the session."
      );
    });

    expect(result.current.error).toBe(
      "Joined room, but user details were not found in the session."
    );
    expect(result.current.currentUser).toBeNull();
    expect(result.current.stage).toBe("SETUP");
  });

  it("createRoom throws error and sets error state if host is missing from session users", async () => {
    const mockSessionWithoutHost: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSessionWithoutHost);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await expect(result.current.createRoom("Alice")).rejects.toThrow(
        "Created room, but host details were not found in the session."
      );
    });

    expect(result.current.error).toBe(
      "Created room, but host details were not found in the session."
    );
    expect(result.current.currentUser).toBeNull();
    expect(result.current.stage).toBe("SETUP");
  });

  it("leaveRoom calls leave API, disconnects websocket, and resets to SETUP", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.leaveSessionByRoomCode).mockResolvedValue({
      message: "Left session",
      newHostName: null,
      sessionClosed: true,
    });

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    await act(async () => {
      await result.current.leaveRoom();
    });

    expect(api.leaveSessionByRoomCode).toHaveBeenCalledWith("MVE8", 10);
    expect(stompService.disconnect).toHaveBeenCalled();
    expect(result.current.session).toBeNull();
    expect(result.current.stage).toBe("SETUP");
  });

  it("manages deck selection rack tray during search stage", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 2,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice", 10, 2);
    });

    act(() => {
      result.current.addToDeck({
        tmdbId: 27205,
        title: "Inception",
        overview: "Overview",
        posterPath: "/inception.jpg",
        releaseYear: 2010,
        voteAverage: 8.4,
      });
    });

    expect(result.current.myDeckSelection).toHaveLength(1);
    expect(result.current.myDeckSelection[0].title).toBe("Inception");

    // Deduplication test: adding same movie again does not duplicate
    act(() => {
      result.current.addToDeck({
        tmdbId: 27205,
        title: "Inception",
        overview: "Overview",
        posterPath: "/inception.jpg",
        releaseYear: 2010,
        voteAverage: 8.4,
      });
    });

    expect(result.current.myDeckSelection).toHaveLength(1);

    // Remove from deck
    act(() => {
      result.current.removeFromDeck(27205);
    });

    expect(result.current.myDeckSelection).toHaveLength(0);
  });

  it("castSwipeVote persists through REST even when WebSocket is connected", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "VOTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    await act(async () => {
      await result.current.castSwipeVote(100, "SUPERLIKE");
    });

    expect(api.castVote).toHaveBeenCalledWith(1, {
      userId: 10,
      movieSuggestionId: 100,
      voteType: "SUPERLIKE",
    });
    expect(stompService.publishVote).not.toHaveBeenCalled();
  });

  it("rejects voting when the session identity is missing", async () => {
    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await expect(result.current.castSwipeVote(100, "LIKE")).rejects.toThrow(
        "Join a room before voting."
      );
    });

    expect(result.current.error).toBe("Join a room before voting.");
  });

  it("keeps the newest refresh response when an older request resolves later", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };
    let resolveOlder!: (session: SessionResponse) => void;
    let resolveNewer!: (session: SessionResponse) => void;
    const olderResponse = new Promise<SessionResponse>((resolve) => { resolveOlder = resolve; });
    const newerResponse = new Promise<SessionResponse>((resolve) => { resolveNewer = resolve; });

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.getSessionByRoomCode)
      .mockImplementationOnce(() => olderResponse)
      .mockImplementationOnce(() => newerResponse);
    vi.mocked(api.getSessionMovies).mockResolvedValue([]);

    const { result } = renderHook(() => useSession(), { wrapper });
    await act(async () => result.current.createRoom("Alice"));

    let olderRefresh!: Promise<void>;
    let newerRefresh!: Promise<void>;
    act(() => { olderRefresh = result.current.refreshSession(); });
    act(() => { newerRefresh = result.current.refreshSession(); });

    await act(async () => {
      resolveNewer({ ...mockSession, status: "SUGGESTING" });
      await newerRefresh;
    });
    await act(async () => {
      resolveOlder(mockSession);
      await olderRefresh;
    });

    expect(result.current.session?.status).toBe("SUGGESTING");
    expect(result.current.stage).toBe("SEARCH");
  });

  it("ignores refresh data started during a stage change that later succeeds", async () => {
    const waitingSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };
    const suggestingSession = { ...waitingSession, status: "SUGGESTING" as const };
    let resolveAction!: (session: SessionResponse) => void;
    let resolveRefresh!: (session: SessionResponse) => void;
    const actionResponse = new Promise<SessionResponse>((resolve) => { resolveAction = resolve; });
    const refreshResponse = new Promise<SessionResponse>((resolve) => { resolveRefresh = resolve; });
    vi.mocked(api.createSession).mockResolvedValue(waitingSession);
    vi.mocked(api.updateSessionStatus).mockImplementation(() => actionResponse);
    vi.mocked(api.getSessionByRoomCode).mockImplementation(() => refreshResponse);

    const { result } = renderHook(() => useSession(), { wrapper });
    await act(async () => result.current.createRoom("Alice"));

    let action!: Promise<void>;
    let refresh!: Promise<void>;
    act(() => { action = result.current.advanceToSearch(); });
    act(() => { refresh = result.current.refreshSession(); });
    await act(async () => {
      resolveAction(suggestingSession);
      await action;
    });
    await act(async () => {
      resolveRefresh(waitingSession);
      await refresh;
    });

    expect(result.current.session?.status).toBe("SUGGESTING");
    expect(result.current.stage).toBe("SEARCH");
  });

  it("ignores an in-flight refresh after a newer room stage event", async () => {
    let roomProgressHandler: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      roomProgressHandler = callback;
      return vi.fn();
    });
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };
    let resolveRefresh!: (session: SessionResponse) => void;
    const refreshResponse = new Promise<SessionResponse>((resolve) => { resolveRefresh = resolve; });
    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.getSessionByRoomCode).mockImplementation(() => refreshResponse);

    const { result } = renderHook(() => useSession(), { wrapper });
    await act(async () => result.current.createRoom("Alice"));

    let refresh!: Promise<void>;
    act(() => { refresh = result.current.refreshSession(); });
    act(() => {
      roomProgressHandler?.({
        eventType: "STAGE_CHANGED",
        roomCode: "MVE8",
        sessionStatus: "SUGGESTING",
        users: mockSession.users,
      });
    });
    await act(async () => {
      resolveRefresh(mockSession);
      await refresh;
    });

    expect(result.current.stage).toBe("SEARCH");
    expect(result.current.session?.status).toBe("SUGGESTING");
  });

  it("updates progress when room progress event arrives over WebSocket", async () => {
    let roomProgressHandler: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      roomProgressHandler = callback;
      return vi.fn();
    });

    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "VOTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    const incomingProgress: VotingProgressResponse = {
      sessionId: 1,
      totalMovies: 5,
      totalUsers: 1,
      completedUserCount: 1,
      allUsersCompleted: true,
      users: [{ userId: 10, displayName: "Alice", votedCount: 5, completed: true }],
    };

    act(() => {
      roomProgressHandler?.({
        eventType: "ALL_VOTING_COMPLETED",
        roomCode: "MVE8",
        userId: 10,
        userDisplayName: "Alice",
        movieSuggestionId: 100,
        tmdbId: 27205,
        movieTitle: "Inception",
        voteType: "LIKE",
        progress: incomingProgress,
      });
    });

    expect(result.current.progress).toEqual(incomingProgress);
  });

  it("automatically transitions to WINNER stage when results arrive over WebSocket", async () => {
    let resultsHandler: ((results: SessionResultsResponse) => void) | null = null;
    vi.mocked(stompService.subscribeToResults).mockImplementation((_roomCode, callback) => {
      resultsHandler = callback;
      return vi.fn();
    });

    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "VOTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    const incomingResults: SessionResultsResponse = {
      sessionId: 1,
      roomCode: "MVE8",
      totalParticipants: 1,
      totalMovies: 5,
      winner: {
        movieSuggestionId: 100,
        tmdbId: 27205,
        title: "Inception",
        overview: "Overview",
        posterPath: "/poster.jpg",
        score: 2,
        yesVotes: 1,
        superlikeVotes: 0,
        noVotes: 0,
        skipVotes: 0,
        matchPercentage: 100,
        isUnanimous: true,
      },
      rankedMovies: [],
    };

    act(() => {
      resultsHandler?.(incomingResults);
    });

    expect(result.current.results).toEqual(incomingResults);
    expect(result.current.stage).toBe("WINNER");
  });

  it("updates room roster immediately when USER_JOINED arrives over WebSocket", async () => {
    let roomProgressHandler: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      roomProgressHandler = callback;
      return vi.fn();
    });

    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    expect(stompService.registerPresence).toHaveBeenCalledWith("MVE8", 10, "Alice");

    // Incoming USER_JOINED event
    act(() => {
      roomProgressHandler?.({
        eventType: "USER_JOINED",
        roomCode: "MVE8",
        userId: 11,
        userDisplayName: "Bob",
        hostName: "Alice",
        sessionStatus: "WAITING",
        users: [
          { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
          { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
        ],
      });
    });

    expect(result.current.session?.users).toHaveLength(2);
    expect(result.current.session?.users[1].displayName).toBe("Bob");
  });

  it("updates room roster and host when USER_LEFT arrives over WebSocket", async () => {
    let roomProgressHandler: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      roomProgressHandler = callback;
      return vi.fn();
    });

    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.joinSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.joinRoom("MVE8", "Bob");
    });

    expect(result.current.isHost).toBe(false);

    // Host Alice leaves -> Bob becomes host
    act(() => {
      roomProgressHandler?.({
        eventType: "USER_LEFT",
        roomCode: "MVE8",
        hostName: "Bob",
        sessionStatus: "WAITING",
        users: [{ id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" }],
      });
    });

    expect(result.current.session?.users).toHaveLength(1);
    expect(result.current.session?.hostName).toBe("Bob");
    expect(result.current.isHost).toBe(true);
  });

  it("transitions stages immediately when STAGE_CHANGED arrives over WebSocket", async () => {
    let roomProgressHandler: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      roomProgressHandler = callback;
      return vi.fn();
    });

    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.joinSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.joinRoom("MVE8", "Bob");
    });

    expect(result.current.stage).toBe("LOBBY");

    // Advance to SUGGESTING
    act(() => {
      roomProgressHandler?.({
        eventType: "STAGE_CHANGED",
        roomCode: "MVE8",
        sessionStatus: "SUGGESTING",
      });
    });

    expect(result.current.stage).toBe("SEARCH");
    expect(result.current.session?.status).toBe("SUGGESTING");
  });

  it("fetchConsensusResults calls getResultsByRoomCode and transitions to WINNER", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "VOTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    const mockResults: SessionResultsResponse = {
      sessionId: 1,
      roomCode: "MVE8",
      totalParticipants: 1,
      totalMovies: 3,
      winner: {
        movieSuggestionId: 100,
        tmdbId: 550,
        title: "Fight Club",
        posterPath: "/fc.jpg",
        overview: "Overview",
        score: 3,
        yesVotes: 1,
        superlikeVotes: 1,
        noVotes: 0,
        skipVotes: 0,
        matchPercentage: 100,
        isUnanimous: true,
      },
      rankedMovies: [],
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.getResultsByRoomCode).mockResolvedValue(mockResults);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    await act(async () => {
      await result.current.fetchConsensusResults();
    });

    expect(api.getResultsByRoomCode).toHaveBeenCalledWith("MVE8");
    expect(result.current.results).toEqual(mockResults);
    expect(result.current.stage).toBe("WINNER");
  });

  it("fetchConsensusResults falls back to calculateResults when getResultsByRoomCode throws", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "VOTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    const mockResults: SessionResultsResponse = {
      sessionId: 1,
      roomCode: "MVE8",
      totalParticipants: 1,
      totalMovies: 1,
      winner: null,
      rankedMovies: [],
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.getResultsByRoomCode).mockRejectedValue(new Error("Not calculated yet"));
    vi.mocked(api.calculateResults).mockResolvedValue(mockResults);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    await act(async () => {
      await result.current.fetchConsensusResults();
    });

    expect(api.getResultsByRoomCode).toHaveBeenCalledWith("MVE8");
    expect(api.calculateResults).toHaveBeenCalledWith(1);
    expect(result.current.results).toEqual(mockResults);
    expect(result.current.stage).toBe("WINNER");
  });

  it("playAgain updates session status to SUGGESTING and transitions back to SEARCH", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "COMPLETED",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    const updatedSession: SessionResponse = {
      ...mockSession,
      status: "SUGGESTING",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.updateSessionStatus).mockResolvedValue(updatedSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    await act(async () => {
      await result.current.playAgain();
    });

    expect(api.updateSessionStatus).toHaveBeenCalledWith("MVE8", "SUGGESTING");
    expect(result.current.stage).toBe("SEARCH");
    expect(result.current.results).toBeNull();
  });

  it("resetToLobby updates session status to WAITING and resets stage to LOBBY", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "COMPLETED",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    const updatedSession: SessionResponse = {
      ...mockSession,
      status: "WAITING",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.updateSessionStatus).mockResolvedValue(updatedSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    await act(async () => {
      await result.current.resetToLobby();
    });

    expect(api.updateSessionStatus).toHaveBeenCalledWith("MVE8", "WAITING");
    expect(result.current.stage).toBe("LOBBY");
    expect(result.current.results).toBeNull();
  });

  it("keeps the current stage and reports an error when returning to lobby fails", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "COMPLETED",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.updateSessionStatus)
      .mockResolvedValueOnce({ ...mockSession, status: "SUGGESTING" })
      .mockRejectedValueOnce(new Error("Room update failed"));

    const { result } = renderHook(() => useSession(), { wrapper });
    await act(async () => {
      await result.current.createRoom("Alice");
    });
    await act(async () => {
      await result.current.playAgain();
    });
    expect(result.current.stage).toBe("SEARCH");

    await act(async () => {
      await result.current.resetToLobby();
    });

    expect(result.current.stage).toBe("SEARCH");
    expect(result.current.error).toBe("Room update failed");
    expect(result.current.isLoading).toBe(false);
  });

  it("submitMyDeck submits selections and sets hasSubmittedDeck to true", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "SUGGESTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.submitMovies).mockResolvedValue([]);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    act(() => {
      result.current.addToDeck({
        tmdbId: 550,
        title: "Fight Club",
        overview: "Overview",
        posterPath: "/fc.jpg",
        releaseYear: 1999,
        voteAverage: 8.4,
      });
    });

    expect(result.current.hasSubmittedDeck).toBe(false);

    vi.mocked(api.submitMovies).mockResolvedValue([]);

    await act(async () => {
      await result.current.submitMyDeck();
    });

    expect(api.submitMovies).toHaveBeenCalledWith(1, {
      userId: 10,
      movies: [
        expect.objectContaining({
          tmdbId: 550,
          title: "Fight Club",
        }),
      ],
    });
    expect(result.current.hasSubmittedDeck).toBe(true);
  });

  it("startVotingDeck auto-commits host unsubmitted deck before starting voting", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "SUGGESTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [{ id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    const votingSession: SessionResponse = {
      ...mockSession,
      status: "VOTING",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.startVoting).mockResolvedValue(votingSession);
    vi.mocked(api.getSessionMovies).mockResolvedValue([]);
    vi.mocked(api.getVotingProgressByRoomCode).mockResolvedValue({
      sessionId: 1,
      roomCode: "MVE8",
      totalMovies: 1,
      totalUsers: 1,
      completedUserCount: 0,
      allUsersCompleted: false,
      users: [],
    });

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    await act(async () => {
      await result.current.startVotingDeck();
    });

    expect(api.startVoting).toHaveBeenCalledWith(1);
    expect(result.current.stage).toBe("SWIPER");
  });

  it("updates submissionProgress and marks user ready when DECK_SUBMITTED arrives", async () => {
    let roomHandler: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      roomHandler = callback;
      return vi.fn();
    });

    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "SUGGESTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.joinSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.joinRoom("MVE8", "Bob");
    });

    expect(result.current.submissionProgress).toEqual({
      submittedCount: 0,
      totalCount: 0,
      readyUserIds: [],
    });

    // Alice submits
    await act(async () => {
      roomHandler?.({
        eventType: "DECK_SUBMITTED",
        roomCode: "MVE8",
        userId: 10,
        userDisplayName: "Alice",
        submittedUserCount: 1,
        totalUserCount: 2,
      });
    });

    expect(result.current.submissionProgress.submittedCount).toBe(1);
    expect(result.current.submissionProgress.totalCount).toBe(2);
    expect(result.current.submissionProgress.readyUserIds).toContain(10);
    expect(result.current.hasSubmittedDeck).toBe(false);

    // Bob (current user) submits
    await act(async () => {
      roomHandler?.({
        eventType: "DECK_SUBMITTED",
        roomCode: "MVE8",
        userId: 11,
        userDisplayName: "Bob",
        submittedUserCount: 2,
        totalUserCount: 2,
      });
    });

    expect(result.current.submissionProgress.submittedCount).toBe(2);
    expect(result.current.submissionProgress.readyUserIds).toContain(11);
    expect(result.current.hasSubmittedDeck).toBe(true);
  });

  it("does not let an in-flight nomination refresh restore a kicked user's submission", async () => {
    let roomHandler: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      roomHandler = callback;
      return vi.fn();
    });
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "SUGGESTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };
    let resolveMovies!: (movies: Awaited<ReturnType<typeof api.getSessionMovies>>) => void;
    const moviesResponse = new Promise<Awaited<ReturnType<typeof api.getSessionMovies>>>(
      (resolve) => { resolveMovies = resolve; }
    );
    vi.mocked(api.joinSession).mockResolvedValue(mockSession);
    vi.mocked(api.getSessionByRoomCode).mockResolvedValue(mockSession);
    vi.mocked(api.getSessionMovies).mockImplementation(() => moviesResponse);

    const { result } = renderHook(() => useSession(), { wrapper });
    await act(async () => result.current.joinRoom("MVE8", "Alice"));
    await act(async () => {
      roomHandler?.({
        eventType: "DECK_SUBMITTED",
        roomCode: "MVE8",
        userId: 10,
        submittedUserCount: 1,
        totalUserCount: 2,
      });
      roomHandler?.({
        eventType: "DECK_SUBMITTED",
        roomCode: "MVE8",
        userId: 11,
        submittedUserCount: 2,
        totalUserCount: 2,
      });
    });

    let refresh!: Promise<void>;
    act(() => { refresh = result.current.refreshSession(); });
    await waitFor(() => expect(api.getSessionMovies).toHaveBeenCalled());
    await act(async () => {
      roomHandler?.({
        eventType: "USER_KICKED",
        roomCode: "MVE8",
        kickedUserId: 11,
        users: [mockSession.users[0]],
      });
    });
    await act(async () => {
      resolveMovies([
        { id: 1, tmdbId: 101, title: "Movie", overview: "", posterPath: "", releaseYear: 2000, userId: 10, userDisplayName: "Alice", suggestedAt: "2026-08-14T00:00:00" },
        { id: 2, tmdbId: 102, title: "Movie 2", overview: "", posterPath: "", releaseYear: 2001, userId: 11, userDisplayName: "Bob", suggestedAt: "2026-08-14T00:00:00" },
      ]);
      await refresh;
    });

    expect(result.current.submissionProgress).toEqual({
      submittedCount: 1,
      totalCount: 1,
      readyUserIds: [10],
    });
  });

  it("kickUser calls api.kickUser and removes user from session state", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.kickUser).mockResolvedValue({
      message: "User Bob was removed from the session by the host.",
      newHostName: null,
      sessionClosed: false,
    });

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    await act(async () => {
      await result.current.kickUser(11);
    });

    expect(api.kickUser).toHaveBeenCalledWith("MVE8", 10, 11, false);
    expect(result.current.session?.users).toHaveLength(1);
    expect(result.current.session?.users[0].displayName).toBe("Alice");
  });

  it("handles USER_KICKED event when current user is the kicked target", async () => {
    let roomHandler: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      roomHandler = callback;
      return vi.fn();
    });

    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.joinSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.joinRoom("MVE8", "Bob");
    });

    expect(result.current.stage).toBe("LOBBY");
    expect(result.current.currentUser?.id).toBe(11);

    // Host kicks Bob (current user)
    await act(async () => {
      roomHandler?.({
        eventType: "USER_KICKED",
        roomCode: "MVE8",
        kickedUserId: 11,
        userId: 11,
        userDisplayName: "Bob",
        message: "You have been removed from the session by the host.",
      });
    });

    expect(stompService.disconnect).toHaveBeenCalled();
    expect(result.current.stage).toBe("SETUP");
    expect(result.current.session).toBeNull();
    expect(result.current.currentUser).toBeNull();
    expect(result.current.kickedNotice).toContain("removed from the session");

    // Dismiss notice
    act(() => {
      result.current.dismissKickedNotice();
    });
    expect(result.current.kickedNotice).toBeNull();
  });

  it("handles USER_KICKED event when another user is kicked", async () => {
    let roomHandler: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      roomHandler = callback;
      return vi.fn();
    });

    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
        { id: 12, displayName: "Charlie", joinedAt: "2026-08-14T00:02:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    expect(result.current.session?.users).toHaveLength(3);

    // Host kicks Charlie (id=12)
    await act(async () => {
      roomHandler?.({
        eventType: "USER_KICKED",
        roomCode: "MVE8",
        kickedUserId: 12,
        userId: 12,
        userDisplayName: "Charlie",
        users: [
          { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
          { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
        ],
      });
    });

    expect(result.current.session?.users).toHaveLength(2);
    expect(result.current.session?.users.map((u) => u.displayName)).toEqual(["Alice", "Bob"]);
    expect(result.current.kickedNotice).toBeNull();
  });

  it("joinRoom during SUGGESTING stage sets stage to SEARCH instead of LOBBY", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "SUGGESTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.joinSession).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.joinRoom("MVE8", "Bob");
    });

    expect(result.current.stage).toBe("SEARCH");
  });

  it("kickUser with banPermanently passes flag to api.kickUser", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE8",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.createSession).mockResolvedValue(mockSession);
    vi.mocked(api.kickUser).mockResolvedValue({
      message: "User Bob was permanently banned from the session by the host.",
      newHostName: null,
      sessionClosed: false,
    });

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.createRoom("Alice");
    });

    await act(async () => {
      await result.current.kickUser(11, true);
    });

    expect(api.kickUser).toHaveBeenCalledWith("MVE8", 10, 11, true);
  });

  it("rehydrates session from sessionStorage on mount into WAITING (LOBBY) stage", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE892",
      hostName: "Alice",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", isHost: true, joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", isHost: false, joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    sessionStorage.setItem(
      "movie_picker_session_auth",
      JSON.stringify({
        roomCode: "MVE892",
        userId: 10,
        displayName: "Alice",
        isHost: true,
        sessionToken: "rehydrate-token",
        savedAt: Date.now(),
      })
    );

    vi.mocked(api.getSessionByRoomCode).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => {
      expect(result.current.stage).toBe("LOBBY");
    });

    expect(result.current.session?.roomCode).toBe("MVE892");
    expect(result.current.currentUser?.displayName).toBe("Alice");
    expect(result.current.isHost).toBe(true);
  });

  it("rehydrates session from sessionStorage on mount into SUGGESTING (SEARCH) stage", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE892",
      hostName: "Alice",
      status: "SUGGESTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", isHost: true, joinedAt: "2026-08-14T00:00:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    sessionStorage.setItem(
      "movie_picker_session_auth",
      JSON.stringify({
        roomCode: "MVE892",
        userId: 10,
        displayName: "Alice",
        isHost: true,
        sessionToken: "rehydrate-token",
        savedAt: Date.now(),
      })
    );

    vi.mocked(api.getSessionByRoomCode).mockResolvedValue(mockSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => {
      expect(result.current.stage).toBe("SEARCH");
    });

    expect(result.current.session?.roomCode).toBe("MVE892");
  });

  it("rehydrates session from sessionStorage on mount into VOTING (SWIPER) stage and fetches deck", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "MVE892",
      hostName: "Alice",
      status: "VOTING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 10, displayName: "Alice", isHost: true, joinedAt: "2026-08-14T00:00:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    sessionStorage.setItem(
      "movie_picker_session_auth",
      JSON.stringify({
        roomCode: "MVE892",
        userId: 10,
        displayName: "Alice",
        isHost: true,
        sessionToken: "rehydrate-token",
        savedAt: Date.now(),
      })
    );

    vi.mocked(api.getSessionByRoomCode).mockResolvedValue(mockSession);
    vi.mocked(api.getSessionMovies).mockResolvedValue([
      {
        id: 1,
        tmdbId: 101,
        title: "Inception",
        overview: "Dream heist",
        posterPath: "/poster.jpg",
        releaseYear: 2010,
        userId: 10,
        userDisplayName: "Alice",
        suggestedAt: "2026-08-14T00:00:00",
      },
    ]);
    vi.mocked(api.getVotingProgressByRoomCode).mockResolvedValue({
      sessionId: 1,
      roomCode: "MVE892",
      totalMovies: 1,
      totalUsers: 1,
      completedUserCount: 0,
      allUsersCompleted: false,
      users: [{ userId: 10, displayName: "Alice", votedCount: 0, completed: false }],
    });

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => {
      expect(result.current.stage).toBe("SWIPER");
    });

    expect(result.current.movieDeck).toHaveLength(1);
    expect(result.current.movieDeck[0].title).toBe("Inception");
  });

  it("auto-rejoins active session if user was removed after disconnect grace period", async () => {
    const mockActiveSession: SessionResponse = {
      id: 1,
      roomCode: "MVE892",
      hostName: "Bob",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 11, displayName: "Bob", isHost: true, joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    const mockRejoinedSession: SessionResponse = {
      id: 1,
      roomCode: "MVE892",
      hostName: "Bob",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 11, displayName: "Bob", isHost: true, joinedAt: "2026-08-14T00:01:00" },
        { id: 12, displayName: "Alice", isHost: false, joinedAt: "2026-08-14T00:02:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    sessionStorage.setItem(
      "movie_picker_session_auth",
      JSON.stringify({
        roomCode: "MVE892",
        userId: 10,
        displayName: "Alice",
        isHost: true,
        sessionToken: "rehydrate-token",
        savedAt: Date.now(),
      })
    );

    vi.mocked(api.getSessionByRoomCode).mockResolvedValue(mockActiveSession);
    vi.mocked(api.joinSession).mockResolvedValue(mockRejoinedSession);

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => {
      expect(result.current.stage).toBe("LOBBY");
    });

    expect(api.joinSession).toHaveBeenCalledWith({
      roomCode: "MVE892",
      displayName: "Alice",
    });
    expect(result.current.currentUser?.displayName).toBe("Alice");
    expect(result.current.isHost).toBe(false);
  });

  it("clears auth and stays in SETUP if auto-rejoin succeeds but user is missing from session users", async () => {
    const mockActiveSession: SessionResponse = {
      id: 1,
      roomCode: "MVE892",
      hostName: "Bob",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 11, displayName: "Bob", isHost: true, joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    const mockRejoinedSessionWithoutUser: SessionResponse = {
      id: 1,
      roomCode: "MVE892",
      hostName: "Bob",
      status: "WAITING",
      maxUsers: 10,
      maxSuggestionsPerUser: 5,
      users: [
        { id: 11, displayName: "Bob", isHost: true, joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    sessionStorage.setItem(
      "movie_picker_session_auth",
      JSON.stringify({
        roomCode: "MVE892",
        userId: 10,
        displayName: "Alice",
        isHost: false,
        sessionToken: "rehydrate-token",
        savedAt: Date.now(),
      })
    );

    vi.mocked(api.getSessionByRoomCode).mockResolvedValue(mockActiveSession);
    vi.mocked(api.joinSession).mockResolvedValue(mockRejoinedSessionWithoutUser);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => {
      expect(sessionStorage.getItem("movie_picker_session_auth")).toBeNull();
    });

    expect(warnSpy).toHaveBeenCalledWith("[SessionContext] Rejoined user missing from session");
    expect(result.current.stage).toBe("SETUP");
    expect(result.current.currentUser).toBeNull();
    warnSpy.mockRestore();
  });

  it("clears sessionStorage and remains in SETUP if session is expired or user not in room", async () => {
    sessionStorage.setItem(
      "movie_picker_session_auth",
      JSON.stringify({
        roomCode: "EXPIRED",
        userId: 99,
        displayName: "Ghost",
        isHost: false,
        sessionToken: "rehydrate-token",
        savedAt: Date.now(),
      })
    );

    vi.mocked(api.getSessionByRoomCode).mockRejectedValue(new Error("Session not found"));

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => {
      expect(sessionStorage.getItem("movie_picker_session_auth")).toBeNull();
    });

    expect(result.current.stage).toBe("SETUP");
  });

  it("deduplicates movie deck if multiple users nominated the same movie", async () => {
    sessionStorage.setItem(
      "movie_picker_session_auth",
      JSON.stringify({
        roomCode: "DUP999",
        userId: 10,
        displayName: "Alice",
        isHost: true,
        sessionToken: "rehydrate-token",
        savedAt: Date.now(),
      })
    );

    const mockVotingSession: SessionResponse = {
      id: 1,
      roomCode: "DUP999",
      hostName: "Alice",
      status: "VOTING",
      maxUsers: 5,
      maxSuggestionsPerUser: 3,
      users: [{ id: 10, displayName: "Alice", isHost: true, joinedAt: "2026-08-14T00:00:00" }],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.getSessionByRoomCode).mockResolvedValue(mockVotingSession);
    // Returns 2 copies of Fight Club (same tmdbId: 550)
    vi.mocked(api.getSessionMovies).mockResolvedValue([
      {
        id: 101,
        tmdbId: 550,
        userId: 10,
        userDisplayName: "Alice",
        title: "Fight Club",
        overview: "Overview",
        posterPath: "/fc.jpg",
        releaseYear: 1999,
        suggestedAt: "2026-08-14T00:00:00",
      },
      {
        id: 102,
        tmdbId: 550,
        userId: 11,
        userDisplayName: "Bob",
        title: "Fight Club",
        overview: "Overview",
        posterPath: "/fc.jpg",
        releaseYear: 1999,
        suggestedAt: "2026-08-14T00:00:00",
      },
    ]);
    vi.mocked(api.getVotingProgressByRoomCode).mockResolvedValue({
      sessionId: 1,
      roomCode: "DUP999",
      totalMovies: 1,
      totalUsers: 1,
      completedUserCount: 0,
      allUsersCompleted: false,
      users: [{ userId: 10, displayName: "Alice", votedCount: 0, completed: false }],
    });

    const { result } = renderHook(() => useSession(), { wrapper });

    await waitFor(() => {
      expect(result.current.stage).toBe("SWIPER");
    });

    expect(result.current.movieDeck).toHaveLength(1);
    expect(result.current.movieDeck[0].title).toBe("Fight Club");
  });

  it("transitions non-host user from WINNER to SEARCH when host starts another round via STAGE_CHANGED", async () => {
    let capturedRoomCallback: ((event: RoomProgressEvent) => void) | null = null;
    vi.mocked(stompService.subscribeToRoom).mockImplementation((_roomCode, callback) => {
      capturedRoomCallback = callback;
      return vi.fn();
    });

    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "WIN1",
      hostName: "Alice",
      status: "COMPLETED",
      maxUsers: 5,
      maxSuggestionsPerUser: 3,
      users: [
        { id: 10, displayName: "Alice", isHost: true, joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", isHost: false, joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.joinSession).mockResolvedValue(mockSession);
    vi.mocked(api.getResultsByRoomCode).mockResolvedValue({
      sessionId: 1,
      roomCode: "WIN1",
      totalParticipants: 2,
      totalMovies: 1,
      winner: {
        movieSuggestionId: 101,
        tmdbId: 550,
        title: "Fight Club",
        overview: "An insomniac office worker...",
        posterPath: "/fc.jpg",
        score: 2,
        yesVotes: 2,
        superlikeVotes: 0,
        noVotes: 0,
        skipVotes: 0,
        matchPercentage: 100,
        isUnanimous: true,
      },
      rankedMovies: [],
    });

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.joinRoom("WIN1", "Bob");
    });

    // Simulate winning transition
    await act(async () => {
      await result.current.fetchConsensusResults();
    });

    expect(result.current.stage).toBe("WINNER");
    expect(result.current.isHost).toBe(false);

    // Host triggers Play Again -> STAGE_CHANGED event with SUGGESTING
    act(() => {
      capturedRoomCallback?.({
        eventType: "STAGE_CHANGED",
        roomCode: "WIN1",
        sessionStatus: "SUGGESTING",
        users: mockSession.users,
      });
    });

    expect(result.current.stage).toBe("SEARCH");
    expect(result.current.results).toBeNull();
    expect(result.current.hasSubmittedDeck).toBe(false);
  });

  it("transitions non-host user from WINNER to SEARCH during refreshSession", async () => {
    const mockSession: SessionResponse = {
      id: 1,
      roomCode: "WIN2",
      hostName: "Alice",
      status: "COMPLETED",
      maxUsers: 5,
      maxSuggestionsPerUser: 3,
      users: [
        { id: 10, displayName: "Alice", isHost: true, joinedAt: "2026-08-14T00:00:00" },
        { id: 11, displayName: "Bob", isHost: false, joinedAt: "2026-08-14T00:01:00" },
      ],
      createdAt: "2026-08-14T00:00:00",
    };

    vi.mocked(api.joinSession).mockResolvedValue(mockSession);
    vi.mocked(api.getResultsByRoomCode).mockResolvedValue({
      sessionId: 1,
      roomCode: "WIN2",
      totalParticipants: 2,
      totalMovies: 1,
      winner: {
        movieSuggestionId: 101,
        tmdbId: 550,
        title: "Fight Club",
        overview: "An insomniac office worker...",
        posterPath: "/fc.jpg",
        score: 2,
        yesVotes: 2,
        superlikeVotes: 0,
        noVotes: 0,
        skipVotes: 0,
        matchPercentage: 100,
        isUnanimous: true,
      },
      rankedMovies: [],
    });

    const { result } = renderHook(() => useSession(), { wrapper });

    await act(async () => {
      await result.current.joinRoom("WIN2", "Bob");
    });

    await act(async () => {
      await result.current.fetchConsensusResults();
    });

    expect(result.current.stage).toBe("WINNER");

    // Session status on backend is updated to SUGGESTING
    vi.mocked(api.getSessionByRoomCode).mockResolvedValue({
      ...mockSession,
      status: "SUGGESTING",
    });
    vi.mocked(api.getSessionMovies).mockResolvedValue([]);

    await act(async () => {
      await result.current.refreshSession();
    });

    expect(result.current.stage).toBe("SEARCH");
    expect(result.current.results).toBeNull();
  });
});

