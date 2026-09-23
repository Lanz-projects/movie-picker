"use client";

import * as React from "react";
import {
  createSession as apiCreateSession,
  getSessionByRoomCode as apiGetSession,
  joinSession as apiJoinSession,
  leaveSessionByRoomCode as apiLeaveSession,
  kickUser as apiKickUser,
  updateSessionStatus as apiUpdateStatus,
  submitMovies as apiSubmitMovies,
  getSessionMovies as apiGetSessionMovies,
  startVoting as apiStartVoting,
  castVote as apiCastVote,
  getVotingProgressByRoomCode as apiGetProgress,
  getResultsByRoomCode as apiGetResultsByRoomCode,
  calculateResults as apiCalculateResults,
} from "@/lib/api";
import { stompService } from "@/lib/websocket";
import { useDeckSelection } from "@/hooks/useDeckSelection";
import { useRoomWebSocket } from "@/hooks/useRoomWebSocket";
import { KickedModal } from "@/components/ui/KickedModal";
import {
  saveSessionAuth,
  loadSessionAuth,
  clearSessionAuth,
  clearVotedSuggestionIds,
} from "@/lib/storage/sessionStorage";
import type {
  SessionResponse,
  UserResponse,
  MovieDto,
  MovieSubmissionDto,
  MovieSuggestionResponse,
  VotingProgressResponse,
  SessionResultsResponse,
  VoteType,
  RoomProgressEvent,
} from "@/types";

export type GameStage = "SETUP" | "LOBBY" | "SEARCH" | "SWIPER" | "WINNER";

export interface DeckSubmissionProgress {
  submittedCount: number;
  totalCount: number;
  readyUserIds: number[];
}

export interface SessionContextType {
  session: SessionResponse | null;
  currentUser: UserResponse | null;
  isHost: boolean;
  stage: GameStage;
  isRehydrating: boolean;
  movieDeck: MovieSuggestionResponse[];
  myDeckSelection: MovieSubmissionDto[];
  hasSubmittedDeck: boolean;
  submissionProgress: DeckSubmissionProgress;
  progress: VotingProgressResponse | null;
  results: SessionResultsResponse | null;
  isConnected: boolean;
  isLoading: boolean;
  error: string | null;
  kickedNotice: string | null;

  createRoom: (hostName: string, maxUsers?: number, maxSuggestions?: number) => Promise<void>;
  joinRoom: (roomCode: string, displayName: string) => Promise<void>;
  leaveRoom: () => Promise<void>;
  kickUser: (targetUserId: number, banPermanently?: boolean) => Promise<void>;
  dismissKickedNotice: () => void;
  refreshSession: () => Promise<void>;
  advanceToSearch: () => Promise<void>;
  addToDeck: (movie: MovieDto) => void;
  removeFromDeck: (tmdbId: number) => void;
  clearMyDeckSelection: () => void;
  submitMyDeck: () => Promise<void>;
  startVotingDeck: () => Promise<void>;
  castSwipeVote: (movieSuggestionId: number, voteType: VoteType) => Promise<void>;
  fetchConsensusResults: () => Promise<void>;
  playAgain: () => Promise<void>;
  resetToLobby: () => Promise<void>;
  clearError: () => void;
}

function deduplicateMovieDeck(movies: MovieSuggestionResponse[]): MovieSuggestionResponse[] {
  const seen = new Set<number>();
  const result: MovieSuggestionResponse[] = [];
  for (const m of movies) {
    const key = m.tmdbId ?? m.id;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(m);
    }
  }
  return result;
}

const SessionContext = React.createContext<SessionContextType | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = React.useState<SessionResponse | null>(null);
  const [currentUser, setCurrentUser] = React.useState<UserResponse | null>(null);
  const [stage, setStage] = React.useState<GameStage>("SETUP");
  const [isRehydrating, setIsRehydrating] = React.useState<boolean>(false);
  const [movieDeck, setMovieDeck] = React.useState<MovieSuggestionResponse[]>([]);
  const [progress, setProgress] = React.useState<VotingProgressResponse | null>(null);
  const [results, setResults] = React.useState<SessionResultsResponse | null>(null);
  const [isLoading, setIsLoading] = React.useState<boolean>(false);
  const [error, setError] = React.useState<string | null>(null);
  const [kickedNotice, setKickedNotice] = React.useState<string | null>(null);
  const [hasSubmittedDeck, setHasSubmittedDeck] = React.useState<boolean>(false);
  const [submissionProgress, setSubmissionProgress] = React.useState<DeckSubmissionProgress>({
    submittedCount: 0,
    totalCount: 0,
    readyUserIds: [],
  });
  const refreshWarningRef = React.useRef<string | null>(null);
  const refreshRevisionRef = React.useRef(0);
  const sessionAuthRevisionRef = React.useRef(0);
  const sessionRevisionRef = React.useRef(0);
  const submissionRevisionRef = React.useRef(0);
  const progressRevisionRef = React.useRef(0);
  const invalidateRefreshes = React.useCallback(() => {
    refreshRevisionRef.current += 1;
  }, []);

  const dismissKickedNotice = React.useCallback(() => {
    clearSessionAuth();
    setKickedNotice(null);
  }, []);

  // Rehydrate active session from sessionStorage on app mount / refresh
  React.useEffect(() => {
    let isMounted = true;

    async function rehydrateSession() {
      const stored = loadSessionAuth();
      if (!stored?.roomCode || !stored?.userId) {
        return;
      }
      if (!stored.sessionToken) {
        clearSessionAuth();
        setError("Room access expired. Try a different name or start a new room.");
        return;
      }
      const authRevision = sessionAuthRevisionRef.current;
      const isAuthCurrent = () => isMounted && authRevision === sessionAuthRevisionRef.current;

      setIsRehydrating(true);

      try {
        const active = await apiGetSession(stored.roomCode);
        if (!isAuthCurrent() || !active?.users) {
          return;
        }

        const me = active.users.find(
          (u) => u.id === stored.userId || u.displayName === stored.displayName
        );

        let effectiveMe = me;
        let effectiveSession = active;

        if (!effectiveMe) {
          // If the user was removed after disconnect grace period but session is still open, auto-rejoin
          if (active.status === "WAITING" || active.status === "SUGGESTING") {
            try {
              const rejoined = await apiJoinSession({
                roomCode: stored.roomCode.trim(),
                displayName: stored.displayName.trim(),
              });

              if (!isAuthCurrent()) return;

              const rejoinedUser = rejoined.users?.find(
                (u) => u.displayName === stored.displayName.trim()
              );

              if (!rejoinedUser) {
                console.warn("[SessionContext] Rejoined user missing from session");
                clearSessionAuth();
                return;
              }

              effectiveSession = rejoined;
              effectiveMe = rejoinedUser;

              saveSessionAuth({
                roomCode: rejoined.roomCode,
                userId: effectiveMe.id,
                displayName: effectiveMe.displayName,
                isHost: effectiveMe.isHost ?? false,
                sessionToken:
                  rejoined.currentSessionToken ||
                  effectiveMe.sessionToken ||
                  stored.sessionToken,
                savedAt: Date.now(),
              });
            } catch (rejoinErr) {
              if (!isAuthCurrent()) return;
              console.warn("[SessionContext] Auto-rejoin failed:", rejoinErr);
              clearSessionAuth();
              return;
            }
          } else {
            clearSessionAuth();
            return;
          }
        }

        if (!effectiveMe || effectiveSession.status === "COMPLETED") {
          clearSessionAuth();
          return;
        }

        setSession(effectiveSession);
        setCurrentUser(effectiveMe);

        if (effectiveSession.status === "SUGGESTING") {
          setStage("SEARCH");
          try {
            const movies = await apiGetSessionMovies(effectiveSession.id);
            if (!isAuthCurrent()) return;
            const readyIds = new Set<number>();
            movies.forEach((m) => {
              if (m.userId) readyIds.add(m.userId);
            });
            if (isAuthCurrent()) {
              if (effectiveMe?.id && readyIds.has(effectiveMe.id)) {
                setHasSubmittedDeck(true);
              }
              setSubmissionProgress({
                submittedCount: readyIds.size,
                totalCount: effectiveSession.users ? effectiveSession.users.length : 1,
                readyUserIds: Array.from(readyIds),
              });
            }
          } catch (err) {
            console.warn("[SessionContext] Could not restore nomination progress:", err);
          }
        } else if (effectiveSession.status === "VOTING") {
          setStage("SWIPER");
          try {
            const movies = await apiGetSessionMovies(effectiveSession.id);
            if (!isAuthCurrent()) return;
            setMovieDeck(deduplicateMovieDeck(movies));
            const prog = await apiGetProgress(effectiveSession.roomCode);
            if (!isAuthCurrent()) return;
            setProgress(prog);
          } catch (err) {
            console.warn("[SessionContext] Could not restore voting data:", err);
          }
        } else if (effectiveSession.status === "WAITING") {
          setStage("LOBBY");
        }
      } catch (err) {
        if (!isAuthCurrent()) return;
        console.warn("[SessionContext] Stored session invalid or expired:", err);
        clearSessionAuth();
      } finally {
        if (isAuthCurrent()) {
          setIsRehydrating(false);
        }
      }
    }

    rehydrateSession();

    return () => {
      isMounted = false;
    };
  }, []);

  const {
    myDeckSelection,
    deckError,
    addToDeck,
    removeFromDeck,
    clearDeck: clearMyDeckSelection,
  } = useDeckSelection(session?.maxSuggestionsPerUser || 5);

  const isHost = React.useMemo(() => {
    if (!currentUser || !session) return false;
    return currentUser.displayName === session.hostName;
  }, [currentUser, session]);

  const handleResults = React.useCallback((incomingResults: SessionResultsResponse) => {
    invalidateRefreshes();
    setResults(incomingResults);
    setStage("WINNER");
  }, [invalidateRefreshes]);

  const fetchConsensusResults = React.useCallback(async () => {
    if (!session?.roomCode) return;
    try {
      const data = await apiGetResultsByRoomCode(session.roomCode);
      setResults(data);
      setStage("WINNER");
    } catch {
      try {
        if (session.id) {
          const calcData = await apiCalculateResults(session.id);
          setResults(calcData);
          setStage("WINNER");
        }
      } catch (err: unknown) {
        console.error("[SessionContext] Failed to fetch consensus results:", err);
      }
    }
  }, [session]);

  const handleRoomEvent = React.useCallback(
    async (event: RoomProgressEvent) => {
      if (
        event.eventType === "STAGE_CHANGED" ||
        (event.eventType === "USER_KICKED" &&
          (event.kickedUserId ?? event.userId) === currentUser?.id)
      ) {
        invalidateRefreshes();
      }
      if (["USER_KICKED", "USER_JOINED", "USER_LEFT", "HOST_CHANGED"].includes(event.eventType)) {
        sessionRevisionRef.current += 1;
      }
      if (event.eventType === "USER_KICKED") submissionRevisionRef.current += 1;
      if (event.eventType === "DECK_SUBMITTED") submissionRevisionRef.current += 1;
      if (event.progress) progressRevisionRef.current += 1;
      // 1. User kicked event
      if (event.eventType === "USER_KICKED") {
        const kickedId = event.kickedUserId ?? event.userId;
        if (kickedId && currentUser && kickedId === currentUser.id) {
          clearSessionAuth();
          stompService.disconnect();
          setKickedNotice(
            event.message || "You have been removed from the session by the host."
          );
          setSession(null);
          setCurrentUser(null);
          setMovieDeck([]);
          clearMyDeckSelection();
          setHasSubmittedDeck(false);
          setSubmissionProgress({ submittedCount: 0, totalCount: 0, readyUserIds: [] });
          setProgress(null);
          setResults(null);
          setStage("SETUP");
          return;
        }

        setSession((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            users: event.users || prev.users.filter((u) => u.id !== kickedId),
            hostName: event.hostName || prev.hostName,
            status: event.sessionStatus || prev.status,
          };
        });

        if (kickedId) {
          setSubmissionProgress((prev) => ({
            submittedCount: Math.max(
              0,
              prev.readyUserIds.includes(kickedId)
                ? prev.submittedCount - 1
                : prev.submittedCount
            ),
            totalCount: event.users
              ? event.users.length
              : Math.max(0, prev.totalCount - 1),
            readyUserIds: prev.readyUserIds.filter((id) => id !== kickedId),
          }));
        }
      }

      // 2. Roster and presence updates
      if (
        event.eventType === "USER_JOINED" ||
        event.eventType === "USER_LEFT" ||
        event.eventType === "HOST_CHANGED"
      ) {
        setSession((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            users: event.users || prev.users,
            hostName: event.hostName || prev.hostName,
            status: event.sessionStatus || prev.status,
          };
        });
      }

      // 2. Stage transitions
      if (event.eventType === "STAGE_CHANGED") {
        setSession((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            status: event.sessionStatus || prev.status,
            users: event.users || prev.users,
            hostName: event.hostName || prev.hostName,
          };
        });

        if (event.sessionStatus === "SUGGESTING") {
          setMovieDeck([]);
          clearMyDeckSelection();
          if ((event.roomCode || session?.roomCode) && currentUser?.id) {
            clearVotedSuggestionIds(event.roomCode || session?.roomCode, currentUser.id);
          }
          setHasSubmittedDeck(false);
          setSubmissionProgress({ submittedCount: 0, totalCount: event.users ? event.users.length : (session?.users?.length || 1), readyUserIds: [] });
          setProgress(null);
          setResults(null);
          setStage("SEARCH");
        } else if (event.sessionStatus === "VOTING") {
          const targetSessionId = session?.id;
          const targetRoomCode = event.roomCode || session?.roomCode;
          if (targetSessionId) {
            try {
              const [movies, initialProgress] = await Promise.all([
                apiGetSessionMovies(targetSessionId),
                targetRoomCode ? apiGetProgress(targetRoomCode) : Promise.resolve(null),
              ]);
              setMovieDeck(deduplicateMovieDeck(movies));
              if (initialProgress) {
                setProgress(initialProgress);
              }
            } catch (err) {
              console.error("[SessionContext] Failed to load movies on VOTING stage start:", err);
            }
          }
          setStage("SWIPER");
        } else if (event.sessionStatus === "COMPLETED") {
          if (session?.roomCode) {
            fetchConsensusResults();
          }
        } else if (event.sessionStatus === "WAITING") {
          setMovieDeck([]);
          clearMyDeckSelection();
          if ((event.roomCode || session?.roomCode) && currentUser?.id) {
            clearVotedSuggestionIds(event.roomCode || session?.roomCode, currentUser.id);
          }
          setHasSubmittedDeck(false);
          setSubmissionProgress({ submittedCount: 0, totalCount: event.users ? event.users.length : (session?.users?.length || 1), readyUserIds: [] });
          setProgress(null);
          setResults(null);
          setStage("LOBBY");
        }
      }

      // 3. Deck submission progress event
      if (event.eventType === "DECK_SUBMITTED") {
        setSubmissionProgress((prev) => ({
          submittedCount: event.submittedUserCount ?? prev.submittedCount + 1,
          totalCount: event.totalUserCount ?? prev.totalCount,
          readyUserIds: event.userId
            ? Array.from(new Set([...prev.readyUserIds, event.userId]))
            : prev.readyUserIds,
        }));
        if (event.userId === currentUser?.id) {
          setHasSubmittedDeck(true);
        }
      }

      // 4. Voting progress
      if (event.progress) {
        setProgress(event.progress);
      }
    },
    [
      session,
      currentUser,
      clearMyDeckSelection,
      fetchConsensusResults,
      invalidateRefreshes,
    ]
  );

  const refreshSessionRef = React.useRef<() => Promise<void>>(() => Promise.resolve());

  const { isConnected } = useRoomWebSocket({
    roomCode: session?.roomCode,
    userId: currentUser?.id,
    displayName: currentUser?.displayName,
    onRoomEvent: handleRoomEvent,
    onResults: handleResults,
    onReconnect: () => {
      refreshSessionRef.current?.();
    },
  });

  const clearError = React.useCallback(() => setError(null), []);

  // Protected API requests clear persisted credentials on 401 and notify the
  // provider so stale room state is not left interactive in the current tab.
  React.useEffect(() => {
    const handleInvalidSessionAuth = () => {
      sessionAuthRevisionRef.current += 1;
      invalidateRefreshes();
      stompService.disconnect();
      setIsRehydrating(false);
      setSession(null);
      setCurrentUser(null);
      setMovieDeck([]);
      clearMyDeckSelection();
      setHasSubmittedDeck(false);
      setSubmissionProgress({ submittedCount: 0, totalCount: 0, readyUserIds: [] });
      setProgress(null);
      setResults(null);
      setStage("SETUP");
      setError("Room access expired. Try a different name or start a new room.");
    };

    window.addEventListener("session-auth-invalid", handleInvalidSessionAuth);
    return () => window.removeEventListener("session-auth-invalid", handleInvalidSessionAuth);
  }, [clearMyDeckSelection, invalidateRefreshes]);

  const createRoom = React.useCallback(
    async (hostName: string, maxUsers = 10, maxSuggestions = 5) => {
      sessionAuthRevisionRef.current += 1;
      invalidateRefreshes();
      setIsLoading(true);
      setError(null);
      try {
        const newSession = await apiCreateSession({
          hostName: hostName.trim(),
          maxUsers,
          maxSuggestionsPerUser: maxSuggestions,
        });

        const hostUser = newSession.users?.find(
          (u) => u.displayName === hostName.trim()
        );

        if (!hostUser) {
          throw new Error("Created room, but host details were not found in the session.");
        }

        const me = hostUser;

        invalidateRefreshes();
        setSession(newSession);
        setCurrentUser(me);
        const sessionToken = newSession.currentSessionToken || me.sessionToken;
        saveSessionAuth({
          roomCode: newSession.roomCode,
          userId: me.id,
          displayName: me.displayName,
          isHost: true,
          sessionToken,
          savedAt: Date.now(),
        });
        setHasSubmittedDeck(false);
        setSubmissionProgress({ submittedCount: 0, totalCount: 0, readyUserIds: [] });
        setStage("LOBBY");
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to create room.";
        setError(message);
        throw err;
      } finally {
        setIsLoading(false);
      }
    },
    [invalidateRefreshes]
  );

  const joinRoom = React.useCallback(
    async (roomCode: string, displayName: string) => {
      sessionAuthRevisionRef.current += 1;
      invalidateRefreshes();
      setIsLoading(true);
      setError(null);
      try {
        const joinedSession = await apiJoinSession({
          roomCode: roomCode.trim(),
          displayName: displayName.trim(),
        });

        const joinedUser = joinedSession.users?.find(
          (u) => u.displayName === displayName.trim()
        );

        if (!joinedUser) {
          throw new Error("Joined room, but user details were not found in the session.");
        }

        const me = joinedUser;

        invalidateRefreshes();
        setSession(joinedSession);
        setCurrentUser(me);
        const sessionToken = joinedSession.currentSessionToken || me.sessionToken;
        saveSessionAuth({
          roomCode: joinedSession.roomCode,
          userId: me.id,
          displayName: me.displayName,
          isHost: me.isHost ?? false,
          sessionToken,
          savedAt: Date.now(),
        });
        setHasSubmittedDeck(false);
        setSubmissionProgress({ submittedCount: 0, totalCount: 0, readyUserIds: [] });
        
        if (joinedSession.status === "SUGGESTING") {
          setStage("SEARCH");
        } else if (joinedSession.status === "VOTING") {
          setStage("SWIPER");
        } else if (joinedSession.status === "COMPLETED") {
          setStage("WINNER");
        } else {
          setStage("LOBBY");
        }
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to join room.";
        setError(message);
        throw err;
      } finally {
        setIsLoading(false);
      }
    },
    [invalidateRefreshes]
  );

  const leaveRoom = React.useCallback(async () => {
    invalidateRefreshes();
    if (!session || !currentUser) {
      clearSessionAuth();
      setSession(null);
      setCurrentUser(null);
      setHasSubmittedDeck(false);
      setSubmissionProgress({ submittedCount: 0, totalCount: 0, readyUserIds: [] });
      setStage("SETUP");
      return;
    }

    try {
      await apiLeaveSession(session.roomCode, currentUser.id);
    } catch {
      // Graceful exit
    } finally {
      invalidateRefreshes();
      clearSessionAuth();
      stompService.disconnect();
      setSession(null);
      setCurrentUser(null);
      setMovieDeck([]);
      clearMyDeckSelection();
      setHasSubmittedDeck(false);
      setSubmissionProgress({ submittedCount: 0, totalCount: 0, readyUserIds: [] });
      setProgress(null);
      setResults(null);
      setStage("SETUP");
    }
  }, [session, currentUser, clearMyDeckSelection, invalidateRefreshes]);

  const refreshSession = React.useCallback(async () => {
    if (!session?.roomCode) return;
    const revision = ++refreshRevisionRef.current;
    const sessionRevision = sessionRevisionRef.current;
    const submissionRevision = submissionRevisionRef.current;
    const progressRevision = progressRevisionRef.current;
    const isCurrentRefresh = () => revision === refreshRevisionRef.current;
    let refreshFailed = false;
    const warnOnce = (area: string, err: unknown) => {
      refreshFailed = true;
      if (refreshWarningRef.current !== area) {
        console.warn(`[SessionContext] Could not refresh ${area}:`, err);
        refreshWarningRef.current = area;
      }
    };
    try {
      const refreshed = await apiGetSession(session.roomCode);
      if (!isCurrentRefresh()) return;
      setSession((previous) =>
        sessionRevision === sessionRevisionRef.current || !previous
          ? refreshed
          : {
              ...refreshed,
              users: previous.users,
              hostName: previous.hostName,
            }
      );

      if (refreshed.status === "SUGGESTING") {
        if (stage !== "SEARCH") {
          setMovieDeck([]);
          clearMyDeckSelection();
          if ((refreshed.roomCode || session.roomCode) && currentUser?.id) {
            clearVotedSuggestionIds(refreshed.roomCode || session.roomCode, currentUser.id);
          }
          setProgress(null);
          setResults(null);
          setStage("SEARCH");
        }
        try {
          const movies = await apiGetSessionMovies(refreshed.id);
          if (!isCurrentRefresh()) return;
          const readyIds = new Set<number>();
          movies.forEach((m) => {
            if (m.userId) readyIds.add(m.userId);
          });
          if (submissionRevision === submissionRevisionRef.current) {
            if (currentUser?.id && readyIds.has(currentUser.id)) {
              setHasSubmittedDeck(true);
            } else {
              setHasSubmittedDeck(false);
            }
            setSubmissionProgress({
              submittedCount: readyIds.size,
              totalCount: refreshed.users ? refreshed.users.length : (session?.users?.length || 1),
              readyUserIds: Array.from(readyIds),
            });
          }
        } catch (err) {
          warnOnce("nomination progress", err);
        }
      } else if (refreshed.status === "VOTING") {
        if (stage !== "SWIPER") {
          setStage("SWIPER");
        }
        try {
          const movies = await apiGetSessionMovies(refreshed.id);
          if (!isCurrentRefresh()) return;
          setMovieDeck(deduplicateMovieDeck(movies));
          const initialProgress = await apiGetProgress(refreshed.roomCode);
          if (!isCurrentRefresh()) return;
          if (progressRevision === progressRevisionRef.current) setProgress(initialProgress);
        } catch (err) {
          warnOnce("voting data", err);
        }
      } else if (refreshed.status === "WAITING") {
        if (stage !== "LOBBY" && stage !== "SETUP") {
          setMovieDeck([]);
          clearMyDeckSelection();
          if ((refreshed.roomCode || session.roomCode) && currentUser?.id) {
            clearVotedSuggestionIds(refreshed.roomCode || session.roomCode, currentUser.id);
          }
          setHasSubmittedDeck(false);
          setSubmissionProgress({ submittedCount: 0, totalCount: refreshed.users ? refreshed.users.length : 1, readyUserIds: [] });
          setProgress(null);
          setResults(null);
          setStage("LOBBY");
        }
      } else if (refreshed.status === "COMPLETED" && stage !== "WINNER") {
        try {
          const data = await apiGetResultsByRoomCode(refreshed.roomCode);
          if (!isCurrentRefresh()) return;
          setResults(data);
          setStage("WINNER");
        } catch {
          try {
            const data = await apiCalculateResults(refreshed.id);
            if (!isCurrentRefresh()) return;
            setResults(data);
            setStage("WINNER");
          } catch (err: unknown) {
            warnOnce("consensus results", err);
          }
        }
      }
      if (!refreshFailed) refreshWarningRef.current = null;
    } catch (err) {
      warnOnce("session", err);
    }
  }, [session, stage, currentUser, clearMyDeckSelection]);

  React.useEffect(() => {
    refreshSessionRef.current = refreshSession;
  });

  // Synchronize room state when user re-focuses or tabs back into the app
  React.useEffect(() => {
    if (!session?.roomCode || stage === "SETUP") {
      return;
    }

    const handleFocusSync = () => {
      if (document.visibilityState === "visible") {
        refreshSession();
      }
    };

    window.addEventListener("focus", handleFocusSync);
    document.addEventListener("visibilitychange", handleFocusSync);

    return () => {
      window.removeEventListener("focus", handleFocusSync);
      document.removeEventListener("visibilitychange", handleFocusSync);
    };
  }, [session?.roomCode, stage, refreshSession]);

  // Fallback polling while non-host is waiting for host actions (e.g. WINNER or LOBBY)
  React.useEffect(() => {
    if (!session?.roomCode || stage === "SETUP" || isHost) {
      return;
    }

    if (stage === "WINNER" || stage === "LOBBY") {
      const interval = setInterval(() => {
        refreshSession();
      }, 3000);

      return () => clearInterval(interval);
    }
  }, [session?.roomCode, stage, isHost, refreshSession]);

  const advanceToSearch = React.useCallback(async () => {
    if (!session) return;
    invalidateRefreshes();
    setIsLoading(true);
    setError(null);
    try {
      const updated = await apiUpdateStatus(session.roomCode, "SUGGESTING");
      invalidateRefreshes();
      setSession(updated);
      setMovieDeck([]);
      clearMyDeckSelection();
      setHasSubmittedDeck(false);
      setSubmissionProgress({ submittedCount: 0, totalCount: updated.users ? updated.users.length : (session.users?.length || 0), readyUserIds: [] });
      setProgress(null);
      setResults(null);
      setStage("SEARCH");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to start movie search.";
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [session, clearMyDeckSelection, invalidateRefreshes]);

  const submitMyDeck = React.useCallback(async () => {
    if (!session || !currentUser) return;
    submissionRevisionRef.current += 1;
    if (myDeckSelection.length === 0) {
      setError("Please select at least 1 movie to submit.");
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      await apiSubmitMovies(session.id, {
        userId: currentUser.id,
        movies: myDeckSelection,
      });
      submissionRevisionRef.current += 1;
      setHasSubmittedDeck(true);
      setSubmissionProgress((prev) => ({
        submittedCount: prev.readyUserIds.includes(currentUser.id)
          ? prev.submittedCount
          : Math.max(1, prev.submittedCount + 1),
        totalCount: session.users ? session.users.length : Math.max(1, prev.totalCount),
        readyUserIds: Array.from(new Set([...prev.readyUserIds, currentUser.id])),
      }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to submit movies.";
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [session, currentUser, myDeckSelection]);

  const startVotingDeck = React.useCallback(async () => {
    if (!session) return;
    invalidateRefreshes();
    setIsLoading(true);
    setError(null);
    try {
      const [updated, movies, initialProgress] = await Promise.all([
        apiStartVoting(session.id),
        apiGetSessionMovies(session.id),
        apiGetProgress(session.roomCode),
      ]);
      invalidateRefreshes();
      setSession(updated);
      setMovieDeck(deduplicateMovieDeck(movies));
      setProgress(initialProgress);

      setStage("SWIPER");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to start voting deck.";
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [session, invalidateRefreshes]);

  const castSwipeVote = React.useCallback(
    async (movieSuggestionId: number, voteType: VoteType) => {
      if (!session || !currentUser) {
        const err = new Error("Join a room before voting.");
        setError(err.message);
        throw err;
      }
      progressRevisionRef.current += 1;
      setError(null);

      try {
        await apiCastVote(session.id, {
          userId: currentUser.id,
          movieSuggestionId,
          voteType,
        });
        progressRevisionRef.current += 1;
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : "Failed to cast vote.");
        throw err;
      }
    },
    [session, currentUser]
  );

  const playAgain = React.useCallback(async () => {
    if (!session) return;
    invalidateRefreshes();
    setIsLoading(true);
    setError(null);
    try {
      const updated = await apiUpdateStatus(session.roomCode, "SUGGESTING");
      invalidateRefreshes();
      setSession(updated);
      setMovieDeck([]);
      clearMyDeckSelection();
      clearVotedSuggestionIds(session.roomCode, currentUser?.id);
      setHasSubmittedDeck(false);
      setSubmissionProgress({ submittedCount: 0, totalCount: 0, readyUserIds: [] });
      setProgress(null);
      setResults(null);
      setStage("SEARCH");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to restart session.";
      setError(message);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [session, currentUser, clearMyDeckSelection, invalidateRefreshes]);

  const resetToLobby = React.useCallback(async () => {
    if (!session) return;
    invalidateRefreshes();
    setIsLoading(true);
    setError(null);
    try {
      const updated = await apiUpdateStatus(session.roomCode, "WAITING");
      invalidateRefreshes();
      setSession(updated);
      setMovieDeck([]);
      clearMyDeckSelection();
      clearVotedSuggestionIds(session.roomCode, currentUser?.id);
      setHasSubmittedDeck(false);
      setSubmissionProgress({ submittedCount: 0, totalCount: 0, readyUserIds: [] });
      setProgress(null);
      setResults(null);
      setStage("LOBBY");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to return to the lobby.");
    } finally {
      setIsLoading(false);
    }
  }, [session, currentUser, clearMyDeckSelection, invalidateRefreshes]);

  const kickUser = React.useCallback(
    async (targetUserId: number, banPermanently?: boolean) => {
      if (!session?.roomCode || !currentUser?.id) return;
      sessionRevisionRef.current += 1;
      setIsLoading(true);
      setError(null);
      try {
        const isPermanent = banPermanently === true;
        await apiKickUser(session.roomCode, currentUser.id, targetUserId, isPermanent);
        sessionRevisionRef.current += 1;
        setSession((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            users: prev.users.filter((u) => u.id !== targetUserId),
          };
        });
        setSubmissionProgress((prev) => ({
          submittedCount: Math.max(
            0,
            prev.readyUserIds.includes(targetUserId)
              ? prev.submittedCount - 1
              : prev.submittedCount
          ),
          totalCount: Math.max(0, prev.totalCount - 1),
          readyUserIds: prev.readyUserIds.filter((id) => id !== targetUserId),
        }));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to remove user.";
        setError(message);
        throw err;
      } finally {
        setIsLoading(false);
      }
    },
    [session, currentUser]
  );

  const effectiveError = error || deckError;

  const value = React.useMemo<SessionContextType>(
    () => ({
      session,
      currentUser,
      isHost,
      stage,
      isRehydrating,
      movieDeck,
      myDeckSelection,
      hasSubmittedDeck,
      submissionProgress,
      progress,
      results,
      isConnected,
      isLoading,
      error: effectiveError,
      kickedNotice,
      createRoom,
      joinRoom,
      leaveRoom,
      kickUser,
      dismissKickedNotice,
      refreshSession,
      advanceToSearch,
      addToDeck,
      removeFromDeck,
      clearMyDeckSelection,
      submitMyDeck,
      startVotingDeck,
      castSwipeVote,
      fetchConsensusResults,
      playAgain,
      resetToLobby,
      clearError,
    }),
    [
      session,
      currentUser,
      isHost,
      stage,
      isRehydrating,
      movieDeck,
      myDeckSelection,
      hasSubmittedDeck,
      submissionProgress,
      progress,
      results,
      isConnected,
      isLoading,
      effectiveError,
      kickedNotice,
      createRoom,
      joinRoom,
      leaveRoom,
      kickUser,
      dismissKickedNotice,
      refreshSession,
      advanceToSearch,
      addToDeck,
      removeFromDeck,
      clearMyDeckSelection,
      submitMyDeck,
      startVotingDeck,
      castSwipeVote,
      fetchConsensusResults,
      playAgain,
      resetToLobby,
      clearError,
    ]
  );

  return (
    <SessionContext.Provider value={value}>
      {children}
      <KickedModal
        isOpen={!!kickedNotice}
        message={kickedNotice || undefined}
        onDismiss={dismissKickedNotice}
      />
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextType {
  const context = React.useContext(SessionContext);
  if (!context) {
    throw new Error("useSession must be used within a SessionProvider");
  }
  return context;
}
