# Movie Picker - Backend Service

Production-grade Spring Boot 4 REST and STOMP WebSocket backend for the Movie Picker application.

---

## Overview

The backend service is responsible for session lifecycle management, real-time presence tracking, TMDB catalog integrations, Gemini AI recommendation parsing, weighted consensus calculations, and distributed request tracing.

---

## Technologies

- **Runtime**: Java 17 (Eclipse Temurin)
- **Framework**: Spring Boot 4.1.0
- **Database Access**: Spring Data JPA / Hibernate ORM 7
- **Database**: PostgreSQL 16 (`prod` profile) / H2 In-Memory (`local` profile and tests)
- **Migrations**: Flyway
- **Real-Time Communication**: Spring WebSocket / STOMP over SockJS
- **Fault Tolerance**: Resilience4j 2.2.0 (CircuitBreaker, Retry)
- **Observability**: Spring Boot Actuator, SLF4J MDC Tracing
- **Security**: Per-IP Token Bucket Rate Limiting, Session Token Validation
- **Build System**: Maven 3.9 (with Maven Wrapper `./mvnw`)

Create and join responses include the caller's `currentSessionToken`. Protected room-mutating REST actions require it in `X-Session-Token`; STOMP `SEND` frames to `/app/vote` and `/app/room/register` require it as a native `X-Session-Token` header. Public `GET` endpoints and room topic subscriptions remain accessible without a token.

---

## Package Structure

```text
com.moviepicker.backend
├── actuator/          # Actuator endpoints and health test verifications
├── client/            # External API clients (TmdbClient, GeminiClient)
├── config/            # WebMvc, WebSocket, Cache, and Property configs
├── controller/        # REST and WebSocket STOMP controllers
├── dto/               # Request, Response, and Mapping DTOs
├── exception/         # Global Exception Handler and custom exceptions
├── logging/           # MDC CorrelationIdFilter and WebSocket ChannelInterceptor
├── model/             # JPA Entities (Session, User, MovieSuggestion, Vote)
├── repository/        # Spring Data JPA Repository interfaces
├── security/          # RateLimiterService, TokenBucket, and SessionSecurity
├── service/           # Core business logic and consensus engine
└── util/              # Mapping utilities, RoomCodeGenerator, Date utilities
```

---

## Local Setup & Installation

### 1. Prerequisites
- **JDK 17 or higher** installed and on `PATH`.
- **PostgreSQL 16** running locally or via Docker on port `5432` when using the `prod` profile.
- A TMDB Read Access Token and an API key for **Google Gemini AI**.

### 2. Environment Configuration
The default `local` profile uses in-memory H2 when `DB_URL` is unset. To use PostgreSQL, activate the `prod` profile and set all three required database variables (the values below match the Docker Compose defaults):

For file-based configuration, copy the repository root `.env.example` to `.env` in the repository root and fill in the values you need. The backend loads that file when started from the repository root or `backend/` directory. Existing system properties and environment variables take precedence over file values. Keep real credentials in the ignored `.env` file or your shell environment, not in the example file.

```bash
# On Linux/macOS
export SPRING_PROFILES_ACTIVE=prod
export DB_URL="jdbc:postgresql://localhost:5432/moviepicker"
export DB_USER="moviepicker"
export DB_PASSWORD="moviepicker_secret"
export APP_ALLOWED_ORIGINS="http://localhost:3000,http://127.0.0.1:3000"
export TMDB_READ_ACCESS_TOKEN="your_tmdb_read_access_token"
export GEMINI_API_KEY="your_gemini_api_key"

# On Windows (PowerShell)
$env:SPRING_PROFILES_ACTIVE="prod"
$env:DB_URL="jdbc:postgresql://localhost:5432/moviepicker"
$env:DB_USER="moviepicker"
$env:DB_PASSWORD="moviepicker_secret"
$env:APP_ALLOWED_ORIGINS="http://localhost:3000,http://127.0.0.1:3000"
$env:TMDB_READ_ACCESS_TOKEN="your_tmdb_read_access_token"
$env:GEMINI_API_KEY="your_gemini_api_key"
```

`APP_ALLOWED_ORIGINS` is a comma-separated list used for both REST CORS and WebSocket origin checks. The local defaults support the frontend on `localhost` or `127.0.0.1` at port `3000`. For self-hosting, set each frontend origin as `scheme://host[:port]` (for example, `https://movies.example.com`); do not include a path.

The `prod` profile requires `DB_URL`, `DB_USER`, and `DB_PASSWORD`, runs Flyway migrations, and validates the database schema with Hibernate. Docker Compose activates `prod` and constructs its backend database settings from `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD`; direct backend runs use the `DB_` settings instead. For a direct run against the Compose database, set `DB_URL` to the host-published PostgreSQL port (5432 by default, or the value configured by `POSTGRES_PORT`). The root `.env.example` includes optional `DB_` entries to enable for this use.

### 3. Run Database Migrations & Start Server
```bash
# On Linux/macOS
./mvnw spring-boot:run

# On Windows
.\mvnw.cmd spring-boot:run
```

The application will start on `http://localhost:8080`.

---

## Resilience & Fault Tolerance

The backend protects upstream integrations against cascading failures using Resilience4j:

### 1. Gemini AI Integration (`GeminiClientImpl`)
- `@CircuitBreaker(name = "geminiApi", fallbackMethod = "generateRecommendationsFallback")`
- `@Retry(name = "geminiApi")`
- **Fallback Behavior**: When Gemini API is unavailable or rate-limited, the client returns a degraded response informing the user without throwing a 500 error or hanging worker threads.

### 2. TMDB Integration (`MovieSearchServiceImpl`)
- `@CircuitBreaker(name = "tmdbApi", fallbackMethod = "searchMoviesFallback")`
- `@Retry(name = "tmdbApi")`
- **Fallback Behavior**: Returns empty paginated responses (`movies: []`) or `null` details gracefully.

---

## Distributed Tracing & Observability

### Correlation ID Flow
1. **HTTP Requests**: Handled by `CorrelationIdFilter` (`OncePerRequestFilter`).
   - Extracts incoming `X-Correlation-ID` header or generates a random UUID.
   - Puts `traceId` into SLF4J MDC.
   - Sets `X-Correlation-ID` on the HTTP response.
   - Cleans up MDC context in a `finally` block to prevent thread pool contamination.
2. **WebSocket STOMP Frames**: Handled by `CorrelationIdChannelInterceptor`.
   - Extracts trace IDs from native STOMP headers on `CONNECT` and `SEND` frames.
   - Stores the trace ID in the WebSocket session attributes for persistent traceability across the connection lifecycle.

---

## Health & Monitoring

Spring Boot Actuator exposes the overall health status without component details at `/actuator/health`:

```bash
curl http://localhost:8080/actuator/health
```

Sample Response:
```json
{"groups":["liveness","readiness"],"status":"UP"}
```

---

## Testing

The backend test suite covers controllers, services, repositories, security filters, rate limiting, and circuit breakers.

### Run All Tests
```bash
./mvnw clean test
```

### Run Specific Test Classes
```bash
# Test Actuator Health
./mvnw test -Dtest=ActuatorHealthTest

# Test Resilience4j Fallbacks
./mvnw test -Dtest=GeminiClientTest,MovieSearchServiceTest

# Test MDC Correlation Tracing
./mvnw test -Dtest=CorrelationIdFilterTest,CorrelationIdChannelInterceptorTest
```
