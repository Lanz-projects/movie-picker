# Movie Picker

A real-time collaborative movie discovery and consensus platform built with Next.js 16, Spring Boot 4, PostgreSQL, STOMP WebSockets, Resilience4j, and Google Gemini AI.

---

## Table of Contents
- [System Architecture](#system-architecture)
- [Key Features](#key-features)
- [Technology Stack](#technology-stack)
- [Prerequisites & API Keys](#prerequisites--api-keys)
- [Quickstart with Docker](#quickstart-with-docker)
- [Manual Local Setup](#manual-local-setup)
- [Configuration Reference](#configuration-reference)
- [REST API Reference](#rest-api-reference)
- [WebSocket API Reference](#websocket-api-reference)
- [Resilience & Observability](#resilience--observability)
- [Testing & Quality Assurance](#testing--quality-assurance)

---

## System Architecture

Movie Picker follows a decoupled, three-tier architecture with real-time bidirectional synchronization over WebSockets and fault-tolerant upstream service integrations.

```mermaid
flowchart TD
    subgraph ClientLayer ["Client Layer (Browser)"]
        UI["Next.js 16 React 19 App<br/>(Tailwind CSS + Lucide)"]
        WSClient["STOMP / SockJS Client"]
    end

    subgraph ContainerRuntime ["Containerized Infrastructure"]
        subgraph BackendService ["Spring Boot 4 Application"]
            Security["Rate Limiting & Security Filters<br/>(Token Bucket + Correlation ID)"]
            RESTController["REST API Controllers<br/>(Session, Search, AI, Vote, Consensus)"]
            WSController["STOMP WebSocket Controller<br/>(Presence & Session Pub/Sub)"]
            ServiceLayer["Core Business Logic<br/>(Consensus Engine, Deck Manager)"]
            ResilienceLayer["Resilience4j Layer<br/>(Circuit Breakers, Retries, Fallbacks)"]
            Actuator["Spring Boot Actuator<br/>(Health, Liveness, Readiness)"]
        end

        Database[("PostgreSQL 16 Database<br/>(Flyway Migrations)")]
    end

    subgraph ExternalServices ["External Upstream APIs"]
        TMDB["The Movie Database (TMDB)<br/>(Search, Trending, Discover)"]
        Gemini["Google Gemini AI API<br/>(Conversational Concierge)"]
    end

    UI -->|REST HTTPS| RESTController
    UI <-->|STOMP WebSockets| WSController
    RESTController --> Security
    Security --> ServiceLayer
    WSController --> ServiceLayer
    ServiceLayer --> ResilienceLayer
    ResilienceLayer -->|HTTP RestClient| TMDB
    ResilienceLayer -->|HTTP RestClient| Gemini
    ServiceLayer -->|Spring Data JPA| Database
```

---

## Key Features

### 1. Multi-Stage Session Workflow
- **Lobby Stage**: Host configures room parameters (max players, nomination limits), generates a unique 6-character room code, and manages participants with real-time kick/ban capabilities.
- **Search & Nomination Stage**: Participants search the TMDB catalog or use the **Vibe Matcher** filter tool to curate nominations.
- **AI Concierge ("I'm Lost")**: Multi-turn conversational recommendations powered by Google Gemini, returning structured suggestions that can be nominated directly.
- **Tinder-Style Swiper Stage**: Participants vote on the aggregated movie deck using keyboard navigation (`A` for Skip, `D` for Like, `W` for Superlike) or touch swipe gestures. Voting resumes at the first unvoted movie after a reload, and rapid repeated input cannot submit multiple votes for the same card.
- **Consensus & Winner Stage**: Instant weighted consensus scoring with podium rankings, vote breakdown statistics, and streaming provider availability.

### 2. Weighted Consensus Engine
The consensus algorithm calculates movie popularity using weighted vote values:
- **SUPERLIKE**: +2 points
- **YES / LIKE**: +1 point
- **SKIP / NO / PASS**: 0 points

Ties are resolved by superlike count, then YES/LIKE count, then the movie suggestion ID.

### 3. Real-Time WebSocket Synchronization
- Built on STOMP over SockJS (`/ws`).
- Automatic presence tracking and disconnection detection with a 5-second reconnect grace period to preserve room memberships across network blips.
- Instant topic broadcasting for stage transitions, member departures, vote counters, and readiness status.

### 4. Enterprise Resilience & Observability
- **Resilience4j Fault Tolerance**: Dedicated circuit breakers and exponential backoff retries for external TMDB and Gemini AI integrations. Upstream outages automatically trigger graceful fallback responses rather than server errors.
- **MDC Correlation ID Tracing**: Unique `X-Correlation-ID` header injection across all incoming HTTP requests and STOMP frames for distributed log traceability.
- **Spring Boot Actuator**: Health, liveness, and readiness probes exposed at `/actuator/health`.

### 5. Production-Optimized Containerization
- **Backend**: Multi-stage build leveraging Spring Boot `layertools` (`dependencies`, `spring-boot-loader`, `snapshot-dependencies`, `application`) on `eclipse-temurin:17-jre-alpine` with an unprivileged `spring` user (~180MB compressed).
- **Frontend**: Next.js `output: 'standalone'` mode on `node:20-alpine` with an unprivileged `nextjs` user (~73MB compressed).

---

## Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS, Lucide Icons, Canvas Confetti |
| **Backend** | Spring Boot 4.1.0, Java 17, Spring Data JPA, Spring Security, Spring WebSocket / STOMP |
| **Resilience & Observability** | Resilience4j 2.2.0, Spring Boot Actuator, SLF4J / MDC Tracing |
| **Database** | PostgreSQL 16 (`prod` / Docker), H2 In-Memory (`local` / tests), Flyway Migrations |
| **Containerization** | Docker, Multi-Stage Dockerfiles, Docker Compose |
| **External APIs** | The Movie Database (TMDB) API v3/v4, Google Gemini AI API (`gemini-3.5-flash-lite`) |
| **Testing** | JUnit 5, Mockito, AssertJ, Vitest, Testing Library, Happy-DOM |

---

## Prerequisites & API Keys

### 1. Required API Keys

#### The Movie Database (TMDB) API Key
1. Register for a free account at [themoviedb.org](https://www.themoviedb.org/).
2. Navigate to **Account Settings > API** at [https://www.themoviedb.org/settings/api](https://www.themoviedb.org/settings/api).
3. Request an API key and copy the **API Key (v3 auth)** or the **API Read Access Token (v4 auth)**.

#### Google Gemini AI API Key
1. Sign in to [Google AI Studio](https://aistudio.google.com/).
2. Click **Get API Key** and generate a new API key.

### 2. Where to Place the Keys

- **For Docker Compose**: Place keys in the root `.env` file (see below).
- **For Manual Local Setup**: Export them in your terminal or configure them in `backend/src/main/resources/application.properties`.

---

## Quickstart with Docker

The fastest way to launch the complete 3-tier application (PostgreSQL, Backend, Frontend) is with Docker Compose.

### Step 1: Clone the Repository
```bash
git clone https://github.com/your-username/movie-picker.git
cd movie-picker
```

### Step 2: Create Environment Configuration
Copy the template to `.env`:
```bash
cp .env.example .env
```

Open `.env` and insert your API keys:
```dotenv
TMDB_READ_ACCESS_TOKEN=your_tmdb_read_access_token_here
GEMINI_API_KEY=your_gemini_api_key_here
```

`APP_ALLOWED_ORIGINS` controls which frontend origins may call the backend over REST or connect over WebSocket. The defaults allow the local frontend at `http://localhost:3000` and `http://127.0.0.1:3000`. If you change `FRONTEND_PORT` or host the frontend elsewhere, set the comma-separated list to its actual origin, for example `https://movies.example.com`. Each entry must contain the scheme, host, and optional port, with no path.

For an HTTPS deployment, set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` in `.env` to the public backend HTTPS URL and its `/ws` endpoint (for example `https://api.movies.example.com` and `https://api.movies.example.com/ws`), and set `APP_ALLOWED_ORIGINS` to the frontend HTTPS origin. These `NEXT_PUBLIC_*` values are embedded in the frontend at image build time, so rebuild the frontend after changing them (`docker compose build frontend && docker compose up -d frontend`). The localhost defaults are for local development only.

The credentials in `.env.example` are local development defaults. Before exposing a deployment, replace `POSTGRES_PASSWORD` with a unique strong secret. Compose binds the published database port to `127.0.0.1` by default; set `POSTGRES_BIND_ADDRESS` only when remote host access is needed, and restrict it at the network firewall. In the `prod` profile, only `/actuator/health` is exposed by default; set `MANAGEMENT_ENDPOINTS_WEB_EXPOSURE_INCLUDE` to explicitly expose additional endpoints. TLS termination and a production network/firewall policy must be provided by the deployment environment.

### Step 3: Start the Containers
```bash
docker compose up -d
```

### Step 4: Access the Application
- **Frontend UI**: [http://localhost:3000](http://localhost:3000)
- **Backend REST & Actuator**: [http://localhost:8080/actuator/health](http://localhost:8080/actuator/health)
- **PostgreSQL Database**: `localhost:5432` (local-development default credentials: `moviepicker` / `moviepicker_secret`; configurable in `.env`)

### Step 5: Stop the Containers
```bash
docker compose down
```

---

## Manual Local Setup

If you prefer to run services individually without Docker:

### 1. Database
The backend defaults to the `local` profile and uses an in-memory H2 database when `DB_URL` is unset. To run against PostgreSQL, start a local instance on port `5432`:
```sql
CREATE DATABASE moviepicker;
CREATE USER moviepicker WITH PASSWORD 'moviepicker_secret';
GRANT ALL PRIVILEGES ON DATABASE moviepicker TO moviepicker;
```

### 2. Backend Setup
```bash
cd backend

# On Linux/macOS
export TMDB_READ_ACCESS_TOKEN="your_tmdb_read_access_token"
export GEMINI_API_KEY="your_gemini_api_key"
export SPRING_PROFILES_ACTIVE=prod
export DB_URL="jdbc:postgresql://localhost:5432/moviepicker"
export DB_USER="moviepicker"
export DB_PASSWORD="moviepicker_secret"
./mvnw spring-boot:run

# On Windows (PowerShell)
$env:TMDB_READ_ACCESS_TOKEN="your_tmdb_read_access_token"
$env:GEMINI_API_KEY="your_gemini_api_key"
$env:SPRING_PROFILES_ACTIVE="prod"
$env:DB_URL="jdbc:postgresql://localhost:5432/moviepicker"
$env:DB_USER="moviepicker"
$env:DB_PASSWORD="moviepicker_secret"
.\mvnw.cmd spring-boot:run
```
For a local H2 run, omit the profile and database variables. The `prod` profile requires all three database values, applies Flyway migrations, and validates the schema with Hibernate. Docker Compose selects `prod` and supplies these settings from `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` in `.env`. The backend starts on port `8080`.

For a direct backend run using the root `.env` file, uncomment the optional `DB_URL`, `DB_USER`, and `DB_PASSWORD` entries in `.env.example` when creating `.env`, and set `DB_URL` to your PostgreSQL host and port. The dotenv loader reads the root `.env` when the backend starts from either the repository root or `backend/`; shell environment variables take precedence.

### 3. Frontend Setup
```bash
cd frontend

# Install dependencies
npm install

# Start development server
npm run dev
```
The frontend will start on [http://localhost:3000](http://localhost:3000).

---

## Configuration Reference

The following variables can be set in the root `.env` for Docker Compose; the backend also loads that file for direct runs. For frontend development outside Compose, set `NEXT_PUBLIC_*` values in the shell before starting the frontend; Next.js does not automatically load the root `.env` from the frontend directory.

| Variable | Default Value | Description |
|---|---|---|
| `TMDB_READ_ACCESS_TOKEN` | None | TMDB API Read Access Token (Required for TMDB requests; sent in the Authorization header) |
| `GEMINI_API_KEY` | None | Google Gemini AI Key (Required for AI Concierge) |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model name |
| `POSTGRES_DB` | `moviepicker` | PostgreSQL database name |
| `POSTGRES_USER` | `moviepicker` | PostgreSQL username |
| `POSTGRES_PASSWORD` | `moviepicker_secret` | PostgreSQL password |
| `POSTGRES_BIND_ADDRESS` | `127.0.0.1` | Host address for the published PostgreSQL port; avoid exposing it to untrusted networks |
| `POSTGRES_PORT` | `5432` | PostgreSQL host port |
| `SPRING_PROFILES_ACTIVE` | `local` by default; `prod` in Compose | Backend database profile |
| `DB_URL` | H2 in `local`; required in `prod` | Backend JDBC URL |
| `DB_USER` | `sa` in `local`; required in `prod` | Backend database user |
| `DB_PASSWORD` | Empty in `local`; required in `prod` | Backend database password |
| `BACKEND_PORT` | `8080` | Spring Boot HTTP port |
| `FRONTEND_PORT` | `3000` | Next.js HTTP port |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8080` | Client-facing backend REST API base URL; embedded in the frontend during build |
| `NEXT_PUBLIC_WS_URL` | `http://localhost:8080/ws` | Client-facing STOMP WebSocket URL; embedded in the frontend during build |
| `APP_ALLOWED_ORIGINS` | `http://localhost:3000,http://127.0.0.1:3000` | Comma-separated frontend origins allowed for REST and WebSocket connections; use scheme, host, optional port, and no path |
| `RATE_LIMIT_ENABLED` | `true` | Enables per-IP Token Bucket rate limiting |
| `MANAGEMENT_ENDPOINTS_WEB_EXPOSURE_INCLUDE` | `health` in `prod` | Spring Actuator endpoints exposed over HTTP in the production profile |

---

## REST API Reference

The API supports both `/api/v1` and legacy `/api` routes where configured. Session-related endpoints use session IDs for mutations and room codes for room lookup.

Session creation and joining return a `currentSessionToken` for the caller. Send it as the `X-Session-Token` header on protected room-mutating REST actions. STOMP `SEND` frames to `/app/vote` and `/app/room/register` require the same token as a native `X-Session-Token` header. Public `GET` endpoints and room topic subscriptions do not require a token.

### Sessions (`/api/v1/sessions`)
| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/v1/sessions` | Create a new room session (returns room code and host token) |
| `POST` | `/api/v1/sessions/join` | Join an existing room using a 6-character room code |
| `GET` | `/api/v1/sessions/{roomCode}` | Get session details and active user roster |
| `PATCH` | `/api/v1/sessions/{roomCode}/status` | Update room status |
| `POST` | `/api/v1/sessions/{sessionId}/leave` | Leave a room by session ID |
| `POST` | `/api/v1/sessions/room/{roomCode}/leave` | Leave a room by room code |
| `POST` | `/api/v1/sessions/room/{roomCode}/kick` | Kick a user from the room |

### Movie Discovery & Search (`/api/v1/movies`)
| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/v1/movies/search?query={q}&page={p}` | Search movies by keyword with caching |
| `GET` | `/api/v1/movies/trending?page={p}` | Retrieve weekly trending movies |
| `GET` | `/api/v1/movies/discover` | Multi-filter discovery (genre, provider, decade, rating, runtime) |
| `GET` | `/api/v1/movies/{tmdbId}` | Get detailed movie metadata, cast, and streaming providers |
| `POST` | `/api/v1/sessions/{sessionId}/movies` | Submit nominated movies |
| `GET` | `/api/v1/sessions/{sessionId}/movies` | Retrieve nominated movies |
| `POST` | `/api/v1/sessions/{sessionId}/start` | Start voting |

### AI Concierge (`/api/v1/ai`, `/api/v1/sessions/{roomCode}/ai`)
| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/v1/ai/recommendations` | Generate conversational recommendations from Gemini |

### Voting & Consensus (`/api/v1/sessions`)
| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/v1/sessions/{sessionId}/votes` | Cast a vote |
| `GET` | `/api/v1/sessions/{sessionId}/votes/progress` | Retrieve voting progress |
| `GET` | `/api/v1/sessions/room/{roomCode}/votes/progress` | Retrieve voting progress by room code |
| `POST` | `/api/v1/sessions/{sessionId}/calculate` | Calculate and broadcast consensus results |
| `GET` | `/api/v1/sessions/{sessionId}/results` | Retrieve consensus results |

### Observability & Health (`/actuator`)
| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/actuator/health` | Overall health status only; component details are hidden |
| `GET` | `/actuator/info` | Build and application metadata; exposed only when configured (also enabled in the local profile). Metrics use the same exposure setting. |

---

## WebSocket API Reference

Real-time events communicate over STOMP via `/ws`.

### Subscribe Channels
| Topic | Description |
|---|---|
| `/topic/room/{roomCode}` | Room updates (as emitted by backend services) |
| `/topic/room/{roomCode}/results` | Consensus results |

### Publish Endpoints
| Destination | Payload | Description |
|---|---|---|
| `/app/room/register` | Registration payload | Registers a WebSocket room participant |
| `/app/vote` | Vote payload | Submits a WebSocket vote |

---

## Resilience & Observability

### Circuit Breakers & Retries
External dependencies are guarded by Resilience4j:
- **`geminiApi`**: Sliding window of 10 calls, 50% failure threshold, 10s wait duration in open state, 3 retry attempts with exponential backoff (multiplier 2x).
- **`tmdbApi`**: Sliding window of 10 calls, 50% failure threshold, 10s wait duration in open state, 3 retry attempts with exponential backoff.

### MDC Correlation Tracing
Every HTTP request generates or accepts an `X-Correlation-ID` header, which is injected into SLF4J MDC context and propagated across log statements and response headers:
```text
2026-08-23 16:10:05.123 [http-nio-8080-exec-1] [f38a19bc-48d0-421c-8e3b-123456789abc] INFO  c.m.b.service.MovieSearchServiceImpl - Executing TMDB trending movies for page=1
```

---

## Testing & Quality Assurance

### Run Backend Tests
```bash
cd backend
./mvnw clean test
```

### Run Frontend Tests
```bash
cd frontend
npm test
```

### Run Frontend TypeScript Validation
```bash
cd frontend
npx tsc --noEmit
```
