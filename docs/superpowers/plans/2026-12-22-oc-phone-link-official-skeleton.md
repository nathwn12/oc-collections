# oc-phone-link official-skeleton UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use tinypowers:subagent-driven-development or tinypowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Owner supplied execution: do it now, native inline (no spawning this run), so Native execution applies.

**Goal:** Give the oc-phone-link app the official OpenCode Android skeleton (drawer home, session thread, docked composer, adaptive widths) while streaming live session activity through the existing beacon proxy.

**Architecture:** Restructure only `AppUi.kt` inside the single-activity Compose app. Extract the sessions drawer into its own composable, host home/thread in an adaptive shell keyed by width, and add visible-only poll loops that re-run the existing load effects. Protocol, pairing flow and persistence code stay untouched.

**Tech Stack:** Kotlin, Jetpack Compose + Material 3 (current BOM), Gradle wrapper with JDK 21, JUnit source-guard tests.

**Spec:** `docs/superpowers/specs/2026-12-22-oc-phone-link-official-skeleton-design.md`

## Global Constraints

- App stays `app.ocphonelink`, versionName 2.5.0 / versionCode 20500, same signing cert; ship by in-place asset override only.
- No new dependencies, no beacon wire change, no plugin version move (plugin stays 2.6.1).
- PIN reset remains PC-only. Pairing logic, health gate, fingerprint compare and pending-state handling unchanged.
- Brand palette unchanged: ground `#0B0F14`, surfaces `#141B22`/`#1C242E`, text `#EEF3F6`, muted `#9FB3C8`, accent `#4DD4E8` on dark only.

## Review Focus

- Paired phone loses its session mid-poll (revoked key): existing `NOT_PAIRED` path must return to discovery, not spin.
- Prompt send races the thread poll: poll skips while a send is in flight; send still refetches on success.
- Rotating or split-screen resizing across 600dp/840dp: layout switches without losing the open session or resetting thread state.
- Empty session list and empty thread: drawer/thread show their existing empty copy, never a blank pane.
- Backgrounding the app: poll loops live in `LaunchedEffect`, so disposal on leaving composition stops them.

---

### Task 1: Source-guard tests for skeleton, adaptive widths and polling

**Files:**
- Modify: `packages/oc-phone-link/android/app/src/test/java/app/ocphonelink/PairingSourceTest.kt`
- Test: same file

**Interfaces:**
- Consumes: `appUi()` helper already in the test class (reads `AppUi.kt` source).
- Produces: `skeletonUsesDrawerAdaptiveAndPolling()` asserting markers `SessionsDrawer`, `BoxWithConstraints`, `840.dp`, `720.dp`, `320.dp`, `delay(5000)`, `delay(2500)`.

- [ ] **Step 1: Write the failing test**

```kotlin
@Test fun skeletonUsesDrawerAdaptiveAndPolling() {
    val ui = appUi()
    assertTrue(ui.contains("fun SessionsDrawer"))
    assertTrue(ui.contains("BoxWithConstraints"))
    assertTrue(ui.contains("840.dp") && ui.contains("720.dp") && ui.contains("320.dp"))
    assertTrue(ui.contains("delay(5000)") && ui.contains("delay(2500)"))
}
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `gradlew testDebugUnitTest --tests "app.ocphonelink.PairingSourceTest.skeletonUsesDrawerAdaptiveAndPolling"` (JDK 21 as `JAVA_HOME`)
Expected: FAIL (assertion, markers absent today).

- [ ] **Step 3: Commit after Task 2 passes (tests land with code)**

---

### Task 2: Adaptive drawer home, thread pane and docked composer

**Files:**
- Modify: `packages/oc-phone-link/android/app/src/main/java/app/ocphonelink/ui/AppUi.kt`

**Interfaces:**
- Consumes: existing `SessionsHome` state (sessions, loading, listError, openSession, listTick), `SessionThread` (ColumnScope extension), `BrandMark`, `BrandHeader`.
- Produces: `SessionsDrawer(...)` composable used by every width class; `BrandMark(size: Dp)` with default 56.dp.

- [ ] **Step 1: Parameterize `BrandMark`** with `size: Dp = 56.dp` so bars can use a small mark.
- [ ] **Step 2: Extract `SessionsDrawer`** holding header (small mark, PC name, compatibility banner), Refresh/Unpair row, countdown/error lines, and the session `LazyColumn` with chevron rows. Selected session highlighted when two-pane.
- [ ] **Step 3: Rebuild `SessionsHome` shell** with `BoxWithConstraints`: `<600.dp` single pane (drawer or thread, as today), `600–839.dp` single pane centred with `widthIn(max = 720.dp)`, `>=840.dp` row (`320.dp` drawer, divider, thread pane or "Select a session" placeholder). Thread calls wrapped in `Column(Modifier.fillMaxSize())` so the existing ColumnScope receiver works in every pane.
- [ ] **Step 4: Dock the composer** in `SessionThread`: wrap the input row in a `Surface(color = BrandSurfaceVariant)` pinned after the message list; send button stays disabled while sending or blank.
- [ ] **Step 5: Run Task 1 test** — expected PASS for drawer/adaptive markers (polling markers still red until Task 3).

---

### Task 3: Live polling for home list and open thread

**Files:**
- Modify: `packages/oc-phone-link/android/app/src/main/java/app/ocphonelink/ui/AppUi.kt`

**Interfaces:**
- Consumes: existing `listTick`/`tick` load effects in `SessionsHome`/`SessionThread`.
- Produces: visible-only poll loops (home 5s while drawer shown, thread 2.5s while open and not sending).

- [ ] **Step 1: Home poll** — `LaunchedEffect(openSession) { while (openSession == null) { delay(5000); if (!loading) listTick++ } }` in `SessionsHome`.
- [ ] **Step 2: Thread poll** — `LaunchedEffect(session.id) { while (true) { delay(2500); if (!loading && !sending) tick++ } }` in `SessionThread`.
- [ ] **Step 3: Run full unit tests** — expected PASS (all guard tests green).

---

### Task 4: Build, verify and ship the in-place override

**Files:**
- Modify: `packages/oc-phone-link/whitelist.json`, `packages/oc-phone-link/CHANGELOG.md`, `CHANGELOG.md`
- Verify: `packages/oc-phone-link/android/app/build/outputs/apk/release/app-release.apk`

- [ ] **Step 1: Build** — `gradlew testDebugUnitTest assembleRelease` (JDK 21).
- [ ] **Step 2: Verify identity** — `aapt2 dump badging` shows package `app.ocphonelink`, 2.5.0/20500, label `OpenCode Link`, icon present; `apksigner verify --print-certs` shows cert SHA-256 `25cce642…e06c6c` (full value in spec-era whitelist records).
- [ ] **Step 3: Record digest** — SHA-256/MD5 of the built APK into `whitelist.json` 2.5.0 entry and both changelogs (Unreleased, no version move).
- [ ] **Step 4: Ship** — commit, push `main`, `gh release upload oc-phone-link-latest … --clobber`, refresh Desktop copy, confirm remote digest equals local.
- [ ] **Step 5: Live gate** — paired phone: prompt from the thread, reply appears without Refresh within one poll interval; report expanded-width check as unverified if no large window is available.
