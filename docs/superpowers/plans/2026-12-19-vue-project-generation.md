# Vue Project Generation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Generate, verify, preview, persist, browse, and download a real Vue + TypeScript frontend project from one confirmed natural-language request.

**Architecture:** DeepSeek returns a bounded JSON project file map and deterministic browser acceptance steps. The backend validates source paths, runs a fixed Vue/Vite/TypeScript toolchain in an isolated temporary directory, inlines the actual build output for the sandbox preview, then verifies it with static checks and Playwright. A passing project snapshot stores source files, feature documentation, preview bundle, workflow, and verification together; the frontend reads that snapshot for preview, code view, history, and ZIP export.

**Tech Stack:** Vue 3, TypeScript, Vite, `@vitejs/plugin-vue`, Node.js, PostgreSQL, Playwright, DeepSeek, Vitest / Node test runner.

**Spec:** `docs/superpowers/specs/2026-12-19-vue-project-generation-design.md`

## Global Constraints

- Generate frontend-only projects using Vue 3 and TypeScript; no model-controlled package manifests or dependency installation.
- Provider output is bounded to 30 files, 150 KB of UTF-8 source, 8,000 output tokens, and 30 seconds for build/typecheck.
- Maximum automatic application repairs: 2. Infrastructure failures stop without another model call.
- Preview iframe keeps `sandbox="allow-scripts"` without same-origin; Playwright test browser blocks external network.
- Persist source, feature documentation, compiled preview, acceptance criteria, workflow and verification atomically as one version.
- Preserve owner scoping, per-generation quota reservation, PostgreSQL idempotency, cancellation semantics, and the current Vue/Element Plus builder UI.

## Review Focus

- Malicious or malformed model paths, imports, oversized maps, and output: schema/path checks reject before filesystem writes.
- TypeScript/Vue compiler errors: build pipeline returns a bounded actionable error and never saves the candidate.
- Broken interactions or runtime errors in the real build: Playwright fails the candidate, with at most 2 model repairs.
- Replayed or concurrent `requestKey`: one model workflow and one saved version; matching replay returns the saved version.
- Existing HTML-only history: remains viewable and exportable through a legacy compatibility path.
- A legacy HTML parent can be optimized in-place; its first passing optimization is persisted as a new Vue project version in the same conversation.

---

### Task 1: Structured project response contract

**Files:**
- Modify `backend/src/provider.js`, `backend/src/stream-json.js`
- Create `backend/src/project-response.js`
- Create `backend/src/project-response.test.js`

**Interfaces:**
- `validateProjectResponse(text)` returns `{files, featureDoc, reply, criteria, steps}` and rejects missing `src/App.vue`, invalid files, duplicate/unsafe paths, unsupported imports, and source totals above 150 KB.
- Provider prompts request Vue SFC + TypeScript source files, feature documentation, 3–8 deterministic acceptance steps, and no HTML/app backend.

- [ ] Test valid Vue project extraction, unicode JSON, required files, unsafe paths, external imports, malformed output, unsupported steps, 30-file cap and 150 KB cap.
- [ ] Implement schema/path validation and provider prompt; retain parser compatibility only for legacy saved versions.
- [ ] Run focused backend tests and verify fake model responses exercise the structured contract.

### Task 2: Fixed isolated build and project packaging

**Files:**
- Modify `backend/package.json` and lockfile
- Create `backend/src/project-builder.js` and focused tests
- Modify `frontend/src/lib/archive.js` and its tests

**Interfaces:**
- `buildProject({files, signal, timeoutMs})` returns `{previewHtml, files, buildMs, bundleBytes}` using platform-owned `index.html`, Vite config, Vue and TS settings.
- `projectFiles(version)` uses `version.files` as canonical project content and adds only fixed runnable scaffolding and `docs/FEATURES.md`; legacy versions still export via the existing HTML conversion.

- [ ] Test generated projects build with Vite, preview bundle inlines local CSS/JS, external requests are absent, traversal/import injection are rejected, and timeout/cleanup runs on success and failure.
- [ ] Add fixed backend toolchain dependencies; create per-build temporary roots with an allowlisted source tree and no npm install or shell invocation.
- [ ] Add `dev`, `typecheck`, and `build` scripts to downloaded ZIP; preserve folders and generated feature documentation.
- [ ] Run focused builder and ZIP tests, including opening the ZIP and checking exact nested paths.

### Task 3: Review, browser acceptance, bounded repair workflow

**Files:**
- Modify `backend/src/review.js`, `backend/src/verify.js`, `backend/src/server.js`
- Modify provider generation interfaces and backend tests

**Interfaces:**
- `verifyApp({previewHtml, steps}, signal)` returns `{count, interactive, buildMs, bundleBytes}` only after real compiled preview runtime and browser interactions pass.
- The generation loop runs project review -> typecheck/build -> Playwright. Only application/code failures trigger a repair prompt containing prior `files` and concise failure output; at most 2 repairs. Tool startup/timeout errors stop immediately.

- [ ] Test successful first attempt, first/second repair success, two failed repairs, non-retryable infrastructure failure, and cancellation before save.
- [ ] Run all candidates through the exact artifact that will become the iframe preview; keep model error output bounded and exclude secrets.
- [ ] Emit clear SSE stages for analysis/feature confirmation, design, code, review/build, browser acceptance, repair and save; successful `done` includes the full version.

### Task 4: Canonical database snapshots and history API

**Files:**
- Modify `backend/src/history.js`, migrations, `backend/src/migrate.js`, `backend/src/server.js`
- Modify `backend/src/api.test.js`

**Interfaces:**
- Version snapshot contains `{files, featureDoc, previewHtml, html, criteria, workflow, verification}`; `html` is a compatibility alias for preview HTML.
- Session history API returns owner-scoped ordered sessions and turns; rename/delete/version selection preserve the established semantics.
- Existing PostgreSQL generation request lease remains the single cross-instance idempotency gate for quota/model call/save.

- [ ] Test atomic save of source/doc/preview, history retrieval across reload, per-owner rename/delete scoping, replay returning saved project, concurrent duplicate requests, failed lease recovery, and no source loss on failed verification.
- [ ] Add/adjust migration indexes or storage columns only if JSONB snapshots prove insufficient; keep a database backup-compatible migration path.
- [ ] Ensure stale lease fencing prevents late older workers from replacing newer output.

### Task 5: Source tree, chat/history, preview and ZIP integration

**Files:**
- Modify `frontend/src/App.vue`, `frontend/src/ProjectExplorer.vue`, `frontend/src/lib/api.js`, `frontend/src/lib/archive.js`, `frontend/src/lib/workspace.js`
- Modify/add frontend tests

**Interfaces:**
- Code explorer displays the exact persisted `version.files` tree and source; feature documentation is selectable.
- Preview uses `version.previewHtml`; historic project-version selection is read-only and does not create a chat turn.
- ZIP export includes the exact stored generated source plus Vue/Vite/TS scaffolding and `docs/FEATURES.md`.

- [ ] Test switch from chat to preview/code, per-version source consistency, history selection, new session blank state, error/retry preservation, and nested ZIP file listing.
- [ ] Remove the generated-source illusion for new versions; route old HTML-only versions through the explicit legacy converter.
- [ ] Ensure iframe renders only passing preview and review/build progress does not cause repeated flashing.

### Task 6: Full regression, local preview and delivery docs

**Files:**
- Update `README.md`, `docs/SUBMISSION.md`, and plan checkboxes
- Review workflow and deployment configuration

- [ ] Run backend and frontend automated suites, production frontend build, backend syntax/dependency checks, and `git diff --check`.
- [ ] Use the running local frontend with its configured backend proxy to exercise a representative Vue app; inspect preview, source tree, history persistence, and downloaded ZIP.
- [ ] Confirm Render migration applies `004_generation_requests.sql` and document any external action requiring user credentials. Do not publish or push without a fresh request.

## Completion Evidence

- Automated backend/frontend suites and production build pass.
- A representative generated app is built, browser-verified, shown in the local UI, persisted as one version, and exported as a runnable multi-file ZIP.
- No failed candidate changes the current app version; only one final verified artifact is used for source view, preview, and download.
