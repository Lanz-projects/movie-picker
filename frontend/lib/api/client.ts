import type { ErrorResponse } from "@/types";
import { clearSessionAuth, loadSessionAuth } from "@/lib/storage/sessionStorage";

export function getApiBaseUrl(): string {
  if (process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "");
  }
  if (typeof window !== "undefined" && window.location.hostname) {
    return `http://${window.location.hostname}:8080`;
  }
  return "http://localhost:8080";
}

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/+$/, "") || "http://localhost:8080";

export class ApiClientError extends Error {
  readonly status: number;
  readonly data?: ErrorResponse;

  constructor(status: number, message: string, data?: ErrorResponse) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.data = data;
  }
}

export async function request<T>(
  endpoint: string,
  options: RequestInit = {}
): Promise<T> {
  const baseUrl = getApiBaseUrl();
  const url = `${baseUrl}${endpoint}`;
  const headers = new Headers(options.headers);

  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  // Automatically attach ephemeral session token if available
  const auth = loadSessionAuth();
  if (auth?.sessionToken && !headers.has("X-Session-Token")) {
    headers.set("X-Session-Token", auth.sessionToken);
  }

  const response = await fetch(url, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let errorData: ErrorResponse | undefined;
    let errorMessage = `HTTP Error ${response.status}: ${response.statusText}`;

    try {
      errorData = (await response.json()) as ErrorResponse;
      if (errorData?.message) {
        errorMessage = errorData.message;
      }
    } catch {
      // Body is not JSON (e.g. proxy HTML error or empty response)
    }

    // A 401 from an authenticated request means the persisted room identity is stale.
    // Clear it immediately so subsequent calls cannot keep replaying an invalid token.
    if (response.status === 401 && auth?.sessionToken) {
      const currentAuth = loadSessionAuth();
      const requestIdentityIsCurrent =
        currentAuth?.sessionToken === auth.sessionToken &&
        currentAuth.roomCode === auth.roomCode &&
        currentAuth.userId === auth.userId;

      if (requestIdentityIsCurrent) {
        clearSessionAuth();
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("session-auth-invalid"));
        }
      }
    }

    throw new ApiClientError(response.status, errorMessage, errorData);
  }

  if (response.status === 204) {
    return null as T;
  }

  return (await response.json()) as T;
}
