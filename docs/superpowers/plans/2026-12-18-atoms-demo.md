# Atoms Demo Implementation Plan

> For agentic workers: REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Deliver a public, no-login Vue app builder demo with DeepSeek generation, persistent quota limits, local version history, and sandboxed preview.

**Architecture:** Vite hosts the Vue 3 + Element Plus SPA on GitHub Pages. A Node HTTP service on Render validates requests, reserves a durable PostgreSQL quota slot, then proxies one streaming DeepSeek JSON generation call. Browser localStorage holds sessions and up to 10 generated versions.

**Tech Stack:** Vue 3, Vite, Element Plus, Vitest, Node.js built-in HTTP/fetch/test, PostgreSQL via pg, Render, GitHub Pages.

**Spec:** docs/superpowers/specs/2026-12-18-atoms-demo-design.md

## Global Constraints

- Prompt length ≤ 3,000 characters. Current HTML ≤ 30 KB. Each model response ≤ 6,000 output tokens.
- Global lifetime quota is 20 model requests. Per IP quota is 3 requests in a rolling hour.
- Reserve quota before calling the provider. Canceled or failed dispatched calls count. Never auto-retry.
- Browser persistence is limited to the current origin and 10 versions.
- Keep API credentials and the challenge prompt out of public source and client assets.

## Review Focus

- UTF-8 and JSON escapes split across upstream chunks; test the incremental parser with split escape sequences and multibyte content.
- Model truncation or malformed JSON; test that it does not replace the current usable version.
- Concurrent requests reaching global or per-IP cap; test atomic reservation does not exceed either limit.
- Database unavailable; test the API fails closed before calling the provider.
- Browser cancellation after upstream dispatch; test prior version remains and quota remains consumed.

---

### Task 1: Vue application shell and visual system

**Files:**
- Create frontend/package.json, frontend/vite.config.js, frontend/index.html
- Create frontend/src/main.js, frontend/src/App.vue, frontend/src/style.css
- Test frontend/src/App.test.js

**Interfaces:**
- Produces Vue SPA mounting at #app, Element Plus plugin, shared theme tokens, responsive workspace shell, free example state, and quota display placeholder.

- [ ] Write tests for initial no-login rendering, Element Plus app mount, and responsive workspace landmarks.
- [ ] Run npm test -- --run in frontend, confirm the tests fail because the app is absent.
- [ ] Add Vue/Vite/Element Plus setup and the single component-driven design system.
- [ ] Run tests and npm run build; expect both to pass.

### Task 2: Browser persistence, preview, and version history

**Files:**
- Create frontend/src/lib/workspace.js, frontend/src/lib/workspace.test.js
- Create frontend/src/components/ChatPanel.vue, frontend/src/components/PreviewPanel.vue, frontend/src/components/VersionHistory.vue
- Modify frontend/src/App.vue

**Interfaces:**
- createWorkspaceStore(storage) exposes load(), save(workspace), appendVersion(workspace, version), and restoreVersion(workspace, versionId).
- Version shape is {id, prompt, html, criteria, criteriaResults, createdAt}.

- [ ] Test fresh initialization, reload persistence, 10-version retention, version selection, restore-as-new-version, and storage errors.
- [ ] Run tests and confirm expected failures.
- [ ] Implement storage and connect chat, preview iframe, criteria checklist, and version selector. Preview uses sandbox=allow-scripts without allow-same-origin.
- [ ] Run the full frontend test suite and build.

### Task 3: Single-call DeepSeek streaming contract

**Files:**
- Create backend/package.json, backend/src/config.js, backend/src/server.js
- Create backend/src/provider.js, backend/src/stream-json.js, backend/src/stream-json.test.js
- Create backend/src/api.test.js

**Interfaces:**
- POST /api/generate accepts {prompt, currentHtml, previousCriteria}.
- SSE events: status {stage}, criteria {items}, delta {text}, done {html}, error {code, message}.
- GET /health returns {ok, remaining, limit}.
- parseGenerationStream(asyncIterable) yields validated criteria and HTML fragments, then returns final {criteria, html}.
- Provider uses DEEPSEEK_API_KEY, DEEPSEEK_MODEL, MAX_OUTPUT_TOKENS=6000. API errors and truncation never yield done.

- [ ] Test plain JSON, split JSON syntax and Unicode chunks, bad JSON, truncated output, missing criteria/HTML, and size limits.
- [ ] Run Node tests and confirm expected failures.
- [ ] Implement the provider adapter with injectable fetch and server-side SSE proxy. Add CORS allow-list, request validation, cancellation propagation, and no automatic retries.
- [ ] Test with a local fake provider and run the full backend suite.

### Task 4: Durable model-use quota

**Files:**
- Create backend/src/quota.js, backend/src/quota.test.js, backend/migrations/001_quota.sql
- Modify backend/src/server.js

**Interfaces:**
- reserveAttempt({pool, ipHash, now}) atomically reserves one of 20 global lifetime slots and one of 3 per-IP rolling-hour slots.
- Schema stores one global usage row and recent hashed-IP attempts. Use a transaction and row lock. Provider calls occur only after reservation commits.
- If DB reservation fails, return 503 without contacting DeepSeek.

- [ ] Test exact 20/21 global boundary, exact 5/6 per-IP/hour boundary, expiry after one hour, simultaneous reservations, and database failure.
- [ ] Run tests and confirm expected failures.
- [ ] Implement transactional reservation and RATE_LIMIT_SALT hashing; expose remaining count from health.
- [ ] Run all backend tests against a local PostgreSQL instance or an injected PostgreSQL-compatible test fixture and document any unavailable local service.

### Task 5: End-to-end workspace wiring and delivery

**Files:**
- Modify frontend/src/App.vue, frontend/src/lib/workspace.js
- Create .github/workflows/pages.yml, render.yaml, .env.example, .gitignore, README.md
- Create frontend/src/lib/api.test.js, frontend/src/e2e/demo.spec.js

**Interfaces:**
- generate({prompt, currentHtml, previousCriteria, signal, onEvent}) consumes the SSE contract from Task 3 and emits typed events.
- Vite base is relative for GitHub Pages project paths. Backend origin is a public frontend config value, never a secret.
- Free example preview does not contact the backend or consume quota.

- [ ] Test event consumption, UTF-8 chunk boundaries, stop behavior, and preservation of the previous version.
- [ ] Run tests and confirm expected failures.
- [ ] Wire generation into Vue components, show remaining quota, display service errors, and disable calls at zero quota.
- [ ] Add deployment configuration and README with env variable names only. Do not add keys or the original challenge prompt.
- [ ] Run frontend/backend unit suites and production build. Run browser tests with a fake backend.
- [ ] If hosting credentials are not available, leave deployment configured but report that online links and real-model smoke test remain.
- [ ] Before handoff, perform one real-model generation and one iteration only when the key is configured, then reset shared quota to 20.

## Final Acceptance

- cd frontend && npm test -- --run && npm run build
- cd backend && npm test
- Browser test proves no-login example flow, generated preview, iteration, reload persistence, restore, cancel preservation, and quota exhaustion UI using a fake model.
- Manual deployment checklist confirms GitHub Pages public access, Render health response, CORS, secret placement, and one real generation plus iteration.
