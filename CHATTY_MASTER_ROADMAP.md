# Chatty master roadmap

Chatty keeps one Next.js and TypeScript client with an Express, Socket.IO, Prisma, and MySQL backend. Android, iOS, Windows, and macOS share the same web codebase. The existing design and communication features are the starting point. Desktop and mobile installation, offline launch, system push, and hosting have their own acceptance gates below.

## Baseline audit

The baseline is `development` at `6656425` after Milestone 8. The audit covered application source, the API and Socket.IO entry points, frontend routes and storage, dependencies and tests, Git history, and database setup. Relevant history includes private attachments (`45f4ec5`), authorization and sessions (`d1c8b3c`), offline delivery (`e2edeca`), the visual design (`59b210a`), advanced messaging (`391b058`), one-to-one calling (`1de9600`), and the two AI phases (`2d17be7`, `6656425`).

| Area                   | Existing behavior and evidence                                                                                                                                                            | Gap                                                                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts               | Password sign-in, bearer sessions, server-side individual revocation, active device listing, presence privacy and blocking                                                                | Identity and credential recovery, MFA, login history, deletion and export, reporting. The browser currently stores a bearer token accessible to same-origin script. Rate limits and media sessions are process-local. |
| Chat and social        | Direct and group chat, basic group administration, user search, profile details, text stories and statuses, forwarding, stars, pins, scheduled text, and disappearing messages            | Friend and community models, channels, richer stories, edit audit policy, folder organization, and scheduled media.                                                                                                   |
| Storage and offline    | Ownership-checked local media, MIME and container validation, range playback, IndexedDB outbox, per-chat drafts, replay-safe send, incremental synchronization, pagination, receipts      | Installable shell, offline read access and eviction policy, account cleanup, object storage, backup and restore, and deployable migration history.                                                                    |
| Calling                | One-to-one voice, video, screen sharing, ICE restart, control of the active endpoint, configurable TURN credentials, history and missed calls, quality feedback and browser-dependent PiP | Real relay and device validation, group SFU, captions and effects. Active calls currently depend on a single backend process.                                                                                         |
| AI                     | Gemini and Groq adapters, assistant, smart reply, translation, writing, summaries, transcription, local spam heuristics, and scoped search by meaning                                     | Live credentials and approved provider verification. Voice and vision work needs capability checks and per-request consent.                                                                                           |
| PWA and infrastructure | Responsive web design, foreground browser notifications, `/health`, local backend and frontend configuration                                                                              | Manifest, service worker, OS installation, durable push subscriptions, repeatable deployment and monitoring.                                                                                                          |

`backend/prisma/schema.prisma` defines the live data model. The existing incremental SQL is in `backend/prisma/updates/`. `database/init.sql` provisions a development database and role. Production needs separate runtime and migration grants and a documented upgrade and rollback path. Baseline Prisma validation and the read-only comparison found no drift on local `chatty_db`.

The December 7 baseline rerun passed all 45 backend tests, both production builds and TypeScript checks, and full frontend ESLint with zero warnings. The previous Milestone 8 run also passed 11 focused Edge workflows across desktop, tablet, and mobile. Browser calling used synthetic media on one machine. Provider-backed AI used mocks. TURN, cross-network calling, physical devices, and live AI remain unverified.

## Milestone status and acceptance criteria

| Milestone                       | Status                                                                                                               | Acceptance criteria                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M9 Account security and privacy | Implemented. Local migrations verified, email delivery tested with a mock.                                           | Single-use email verification and reset with safe sessions, authenticator enrollment and recovery codes, login history and alerts, scoped export and deletion, private reporting and privacy controls. Document the separate E2EE phase and threat model.                                                                                                                                 |
| M10 Advanced social             | Implemented and verified on disposable MySQL and Edge. Local migration verified.                                     | Unique usernames and QR contacts, friend and contact management, profile cover and biography, media stories and close friends, viewer and reaction access, communities and channels with safe discovery and moderation. Test visibility, membership, invites and blocking across accounts.                                                                                                |
| M11 Advanced messaging          | Implemented. Disposable migration, regression and Edge checks passed. Local migration verified.                      | Add GIFs, user sticker packs, edit-history policy, chat folders, mentions, group permissions, scheduled media, and media compression. Demonstrate multi-device convergence and backup/restore against disposable data.                                                                                                                                                                    |
| M12 Advanced calling            | Implemented and verified locally with three Edge sessions. Real-device captions and external TURN remain unverified. | Keep one-to-one recovery, quality and PiP. Add authenticated small-group calls, assess an SFU for larger rooms, and verify relay, captions, noise suppression, blur and virtual backgrounds on supported devices.                                                                                                                                                                         |
| M13 Advanced AI                 | Verified with mock providers.                                                                                        | Move to M14. External language quality, installed speech voices, and real provider quotas require separate live checks.                                                                                                                                                                                                                                                                   |
| M14 UI and accessibility        | Core interface and media preferences verified.                                                                       | Continue to M15. Broader translation of specialty dialogs and backend-generated messages remains open.                                                                                                                                                                                                                                                                                    |
| M15 Administration              | Verified locally                                                                                                     | Move to M16. Provision production administration roles only when authorized.                                                                                                                                                                                                                                                                                                              |
| M16 PWA                         | Browser integration verified                                                                                         | Move to M17. Actual OS installations on physical devices remain in the M20 checklist.                                                                                                                                                                                                                                                                                                     |
| M17 Offline synchronization     | Verified in production Edge build                                                                                    | Move to M18. Test eviction and longer offline sessions on physical devices during M20.                                                                                                                                                                                                                                                                                                    |
| M18 Push                        | Implemented and verified with disposable MySQL and mocks. Live acceptance pending.                                   | Verify the live schema and migration, real VAPID delivery, and notification behavior on physical devices.                                                                                                                                                                                                                                                                                 |
| M19 Infrastructure              | M19.1–M19.8 implemented; hosted CI run pending                                                                       | Native Node.js deployment, environment validation, same-origin HTTPS routing, durable MySQL push jobs, secure local media, encrypted backup/recovery, structured redacted logs, local-only readiness, operational metrics and least-privilege GitHub Actions checks are implemented. Production acceptance and first hosted CI run remain pending. Docker/Compose and Redis are deferred. |
| M20 Security and performance    | Local automated QA passed; external/manual checks pending                                                            | 158 backend and 16 frontend tests passed across disposable MySQL/local fixtures; TypeScript, frontend lint and production builds passed. The npm audit endpoint was unreachable, and physical-device, assistive-technology, deployed-network and performance checks remain open.                                                                                                          |
| M21 Deployment readiness        | Runbooks and release report complete; not production-ready                                                           | Native deployment, migration, backup, rollback and incident steps are documented. Production HTTPS/WSS, public Caddy, external providers, persistent hosting and device verification remain release gates.                                                                                                                                                                                |

## M9 delivery phases

1. **Email ownership and account recovery.** Introduce purpose-bound codes with bounded retries, verified address state and password reset with durable invalidation of older sessions. Start with an injectable email transport. Verify delivery with a mock and keep live delivery separate.
2. **Authenticator and sign-in safety.** Add standard TOTP with protected secrets, replay prevention, single-use recovery codes, IP-safe device history, and new-device notifications. Verify enrollment, sign-in, recovery, disablement and existing device revocation.
3. **Privacy, export, deletion and reporting.** Separate user consent, moderation evidence, and historical message attribution. Reauthenticate destructive account actions and preserve other users’ conversation data. Verify caller scoping and test without live account deletion.
4. **E2EE design gate.** Document trust assumptions and acceptance tests for audited libraries and separate cryptographic review. Do not enable a plaintext downgrade or claim encryption based on transport protection.

Changes to an existing deployment need a reviewed additive SQL migration, a verified private database backup and a post-migration read-only comparison. Test migrations and destructive user flows against disposable MySQL first. Existing test fixtures and screenshots stay outside the committed scope. Milestone commits stay local.

### M9 verification and operating limits

- The three additive migration files passed on disposable MySQL. The local `chatty_db` was backed up outside the repository before applying them. Prisma reports no schema drift. Data checksums for every original column matched across all 14 existing tables.
- All 49 regression tests passed after M9. The new tests cover single-use links, credential rotation, RFC 6238 TOTP vectors, recovery-code races, login activity, account isolation, reporting, and deletion that preserves shared history and group administration. Both builds, TypeScript and full frontend ESLint passed. A 390 px Edge smoke test passed for recovery and the security settings.
- Configure the backend email sender and authenticator encryption key before relying on those flows outside the test environment. No live email was sent and no existing account was deleted during verification. Login alerts use browser identity as a heuristic and appear in active sessions. Report review belongs to M15.
- Message and attachment content remains server-readable. The [E2EE threat model and acceptance gate](docs/e2ee-threat-model.md) defines a separate implementation and review phase.

### M10 work order

1. Add unique usernames, contact sharing and contact relationships. Keep anonymous and blocked discovery limited and leave established chats available.
2. Add profile covers and media stories with protected attachment access, contact-based and close-friend visibility, reactions and viewer lists.
3. Add community and channel membership, invitations and posting roles. Test privacy, moderation and revocation across all entry points.

### M10 verification and operating limits

- Added normalized unique usernames, locally generated QR contact cards, contact requests and close-friend controls. Contacts must accept a request, and blocking removes the relationship and any pending private community invitation between those two accounts.
- Added profile covers and protected photo and video stories. Story media follows the same audience and expiry rules as its story, and only the author can list viewers and their reactions.
- Added public and invitation-only communities, public and private channels, channel publication roles, and community bans. Removing a member revokes channel history access. Reporting uses the account and message report flow from M9.
- The M10 SQL adds four tables plus nullable links or safe defaults on `User`, `Chat`, and `Story`. After a verified private backup of local `chatty_db`, the additive migration ran successfully. Existing column checksums matched across all 18 prior tables and Prisma reported no drift.
- All 53 backend checks passed on disposable MySQL. Both builds, TypeScript and frontend lint passed. Edge smoke passed at 390 px and 1440 px for contact links, requests, close-friend stories, viewer lists and channel posting roles.
- QR rendering and its destination were verified in Edge. A physical camera scan remains unverified. Public channels can be joined by members of the parent community. Platform-wide reports are stored for the M15 moderation dashboard.

### M11 work order

1. Add private chat folders, message edit history, group mentions and granular group permissions using existing membership and message locks.
2. Add GIF and custom sticker workflows, scheduled media and media compression through the validated attachment pipeline.
3. Add account-scoped chat backup and restore with an explicit data format and integrity checks. Verify multi-device convergence and retries against disposable data.

### M11 verification and operating limits

- Added synchronized private folders, opt-in author-only edit history, username mentions, and controls for group posting, adding members, pinning and admin roles. The API rechecks posting permissions at scheduled delivery. Removing a member invalidates their folder entry.
- GIF and custom sticker files use validated uploads and authenticated media routes. Scheduling reserves the author's attachment until delivery, replacement or cancellation. Sent sticker files remain accessible to authorized chat members after the pack is removed.
- Chat backups encrypt selected conversations locally with an independent passphrase. Restoration produces a private, read-only archive for the same account and origin. Backup excludes disappearing and deleted messages and caps one export at 3,000 messages and 16 MiB of optional embedded files.
- All 57 backend tests passed on disposable MySQL, including encryption authentication, schedule retries, permissions and media ownership. Both builds, TypeScript and frontend lint passed. Edge smoke checked folders, edit history, two-session mentions, backup restore and photo compression at mobile and desktop widths. A separate Edge test reduced a synthetic 24 MB video to 3.6 MB and retained the audio track.
- The local SQL migration adds six tables and columns on `User`, `Chat`, and `ScheduledMessage`. After a verified private backup, all original column checksums matched across 22 tables. Prisma reports no schema drift.
- Short video compression depends on the browser's capture and encoding support. Unsupported or insufficient compression leaves the original file intact. [Media element capture](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/captureStream)

### M12 verification and operating limits

- Added group voice and video for up to four members with authenticated signaling, device-scoped resume, permission revocation, connection status, noise suppression, and browser-dependent picture-in-picture. Three independent Edge sessions exchanged synthetic media and recovered after an explicit Socket.IO transport closure.
- Group and direct calls offer optional on-device captions and local blur and virtual backgrounds. The group smoke verified both camera effects publish a processed track, and checked the caption capability control. Speech accuracy and availability for English, Sinhala, and Tamil remain to be tested on physical devices.
- The TURN credentials endpoint supports authenticated temporary relay credentials and relay-only verification. Real cross-network relay testing needs a configured TURN service. [Calling architecture and TURN runbook](docs/group-calling.md)
- Compared LiveKit and mediasoup for scaling above the four-user mesh. This milestone required no schema change.
- Both builds, TypeScript, frontend lint and all 58 backend tests passed. Calling checks cover unauthorized joins, capacity, competing direct calls, scoped signaling, reconnect and revocation.

### M13 verification and operating limits

- Advanced AI adds recorded voice prompts, local reading of assistant answers, image descriptions, PDF and plain-text summaries, and generated stickers that can be saved to private packs. The new tools name the provider and require confirmation. Provider credentials remain server-side.
- Live translation only processes eligible incoming plain text in the open chat after opt-in. Translations are cleared when leaving the chat or turning the tool off. The frontend limits the queue and the API rechecks session, access, and source text after provider calls.
- Meeting summaries use selected plain-text notes from groups with 2 to 20 members. Each member reviews and approves the exact notes and named provider. Membership or note changes invalidate the request, and withdrawal suppresses an in-flight result. Review state is kept in server memory for up to 30 minutes and expires on restart. The result displays privately to the organizer.
- Improved opt-in local warnings for suspicious sign-in links, urgent payment requests, and investment scams. All 60 backend tests passed on disposable MySQL, including synthetic English, Sinhala and Tamil input, provider authorization, scope, validation, and unanimous consent. Two Edge sessions at 1440px and 390px verified meeting consent and a private result, optional live translation, and clearing translated text. Both production builds, TypeScript and frontend lint passed.
- This milestone requires no schema change. External quality and provider quotas remain unverified. Browser read-aloud depends on installed local language voices. Real provider requests require approval.
- Main changes are in the server AI routes, input validation, provider adapters and meeting consent service, the chat and assistant dialogs, local spam checks, focused regression tests, and the AI configuration instructions in the README.

### M14 verification and operating limits

- Added AMOLED mode and a custom accent picker with computed contrast for primary actions. The browser remembers appearance and interface language. Sinhala, Tamil, and English are available across sign-in and recovery, navigation, core chat controls, and common profile and notification settings.
- Added browser-local sound choices and previews, including an account-scoped MP3, WAV, or Ogg upload. The existing account sound preference still controls playback for incoming messages.
- Low-data mode defers chat photo, audio, and video previews and skips wallpapers, covers, and avatar downloads. Normal media uses asynchronous image decoding and the existing lazy loading. Reduced-motion preferences and keyboard focus restoration remain available.
- Edge verified preference persistence after reload, the contrast of a light custom accent against button text, keyboard focus restoration, reduced-motion styles, and layout at 390px, 768px, and 1440px. A protected image remained unloaded until requested. The custom sound check verified handoff to the browser player using a synthetic WAV and an instrumented playback call. [WCAG contrast guidance](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)
- Frontend production build, TypeScript, and lint passed. No schema change or new dependency. Some advanced dialogs and server-generated messages are still in English. Physical-device sound playback and assistive-technology checks remain for M20.
- Changes are in the shared theme and language settings, authentication and account forms, chat surfaces, media loading, and local notification playback.

### M15 verification and operating limits

- Added the scoped administration dashboard, an operator role command, the report review queue, reversible user suspension, aggregate activity, storage and health summaries, service announcements and maintenance, sanitized server errors, AI request outcomes, and durable change auditing.
- Moderators can review reports. Administrators have additional account and operational controls. Report review exposes the reporter’s submitted note and account IDs. Private messages and attachments retain their usual membership authorization. Suspension revokes sessions and pauses scheduled delivery while preserving account data.
- Both production builds, TypeScript, frontend lint, and all 61 backend tests passed. The admin test verified role boundaries, private chat restrictions, socket disconnection, token revocation, maintenance on REST and Socket.IO, paused scheduled delivery, and content-free operational counters. Edge verified the protected dashboard and audit at 1440px and a realtime announcement plus standard-account denial at 390px.
- The additive SQL created three operations tables and added suspension and report review fields. The disposable migration preserved the pre-existing fixture. On local `chatty_db`, the verified private backup preceded migration. All original column checksums matched across 28 pre-existing tables and Prisma reported zero schema drift.
- Operational error records and hourly AI request outcomes are process-local. No permanent role was granted to a local user. The README records how the server operator can review and apply a role change.

### M16 verification and operating limits

- Added a standalone manifest, regular and maskable icons, Apple touch icon, secure-context service worker, installation entry point, and a waiting-update control. The offline fallback and public build assets are cached. Authentication pages, API responses, and private media stay outside Cache Storage.
- The production build, TypeScript, frontend lint, and service-worker syntax check passed. A temporary regular Edge profile reported zero installability errors. Through a loopback proxy, Edge verified update activation and reload, old cache removal, cache isolation, fallback when the origin was unavailable, and recovery after restoring it.
- The README records browser installation steps for Android, iOS, Windows, and macOS. This milestone verified Chromium installability and the web behavior. Actual OS installation and long-running device behavior remain unverified. [Browser installation guidance](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)
- Changes are in the manifest and root metadata, shared PWA controls, service worker, fallback page, icons, and Next response headers. No schema change or new dependency.

### M17 verification and operating limits

- Added opt-in, session-encrypted IndexedDB history, a bounded anonymous PWA shell, encrypted drafts, and explicit per-attachment copies. The limits are 50 conversations and 120 recent messages per conversation, plus 5 MiB per saved attachment and 32 MiB of saved media. Disappearing and deleted messages stay out of the saved history.
- Extended the existing IndexedDB outbox with sign-out cleanup and session checks on writes. The server’s existing client message IDs handle retries. Chatty reconciles stored history with the authoritative conversation on reconnect and clears cached records when access is removed.
- Signing out clears local history, attachment copies, drafts, and queued sends for the active account. Offline sign-out clears this browser immediately. Server revocation requires the reachable logout endpoint.
- Frontend production build, TypeScript, lint, and worker syntax validation passed. Edge verified a hard reload with an unavailable origin and offline networking, saved text and a protected photo, draft restoration, remote edit reconciliation, a single queued delivery, deletion of browser storage on sign-out, and another account with no access to the offline records.
- Main changes are in the PWA shell, authentication state, IndexedDB storage, chat timeline and media, drafts, and the outbox. No backend schema change or new dependency. Browser storage retention and physical-device behavior remain to be checked.

### M18 verification and operating limits

- M18-A verified account and session changes with push disabled on M17 and migrated M18 disposable MySQL. All 14 targeted tests passed on each schema. The additive migration preserved the fixture and reported zero schema drift. Eight mocked logout response checks and an Edge smoke test with a mocked API covered failure, retry, an already-invalid session, and offline sign-out.
- M18-B verified stable message and call notification IDs, deduplication, opt-in previews, and group-call links that wait for Socket.IO. Five mocked tests and a mocked relay payload check passed.
- M18-C verified bounded retries, `404` and `410` subscription cleanup, pagination beyond 120 devices, queue overflow reporting, and session-scoped rotation recovery. All 16 targeted tests passed, including the five M18-B regressions. Frontend and backend TypeScript checks, targeted ESLint, and service-worker syntax validation passed.
- The push API and Socket.IO integration test passed on disposable migrated MySQL with a mocked relay transport.
- Live acceptance remains pending. Verify the target schema and backup before applying the additive migration, then confirm zero schema drift before enabling push. Validate real VAPID delivery for messages and calls on supported physical Android, installed iOS or iPadOS, and desktop devices. Include background and closed-app delivery, permissions, privacy defaults, reconnect and rotation, and notification deep links. See the [upgrade and rollback instructions](README.md#schema-upgrade-and-rollback).
- At M18, pending jobs and retries lived in the backend process and were lost on restart. M19.4 below adds durable storage and replay.

### M19.2 Environment and Secrets Validation

- Completed startup validation for MySQL connection URLs, environment mode, port, JWT signing secrets and expiration, and normalized application origins. Production requires HTTPS and a strong signing key.
- Validated explicit trusted proxy addresses and subnets, MFA encryption keys, STUN/TURN settings and relay-only mode, writable upload paths, selected Gemini/Groq models and credentials, account email settings, and matching VAPID P-256 keys. Optional services can remain disabled with empty settings. Invalid configured settings fail startup with messages that omit credential values.
- Updated the backend environment example and shared validation with the existing service consumers. No database migration or new dependency was needed.
- Backend TypeScript check and production build passed. `npm run test:config` passed all 58 runtime configuration tests using synthetic settings. All six mocked push recovery tests passed. Live provider credentials, external TURN, proxy topology, and deployment filesystem permissions require verification in the target environment.

### M19.3 HTTPS and Same-Origin Production Routing

- Added a same-host Caddy configuration for HTTPS, HTTP redirects, HSTS, direct Express API and Socket.IO routing, polling and upgrades, and private legacy upload paths. Next.js serves the web application and PWA assets. The Caddy configuration preserves the query string when normalizing the Socket.IO path.
- Production Express binds to loopback and requires an explicitly configured matching trusted proxy IP. API and Engine.IO requests verify the forwarded HTTPS scheme, public host and one client address. Socket handshake budgets use the validated client address. Existing Origin, cookie authentication and session-bound CSRF checks remain in use.
- Next.js starts on IPv4 loopback. The `CHATTY_PROXY_MODE=caddy` build/runtime setting delegates API and Socket.IO routing to Caddy. Local development retains the Next.js proxy. The README and environment examples record the required native deployment settings.
- Both TypeScript checks and production builds passed. All 68 backend configuration tests, two production-routing tests and 16 frontend session, socket and notification/push regression tests passed. The local routing fixture exercised real HTTP requests and polling-to-WebSocket upgrades with synthetic proxy headers and mocked Prisma, including uploads, authenticated media byte ranges, session/CSRF checks and rejection of invalid proxy metadata.
- Caddy availability and configuration validation, certificate issuance/renewal, HTTPS/WSS through the actual Caddy process, external port isolation, real TURN/media connectivity, installed PWA behavior and external push delivery remain deployment acceptance checks. No public domain or live database was used in this milestone.

### M19.4 Durable Jobs and Push Retries

- Added the indexed `PushJob` table using the additive migration `backend/prisma/updates/20261221_durable_push_jobs.sql`. Message outbox entries commit with normal, forwarded and scheduled messages through the existing chat transaction. The existing persistent schedule state still prevents duplicate message creation. Paged fanout commits the delivery jobs and cursor together, with deterministic event/device IDs for duplicate suppression.
- The native worker uses atomic conditional claims, 30-second renewable leases, six concurrent work items per instance and three total attempts per delivery. Transient retries use bounded exponential backoff and jitter, honoring Retry-After within notification deadlines. Expired or exhausted jobs become terminal and bounded cleanup retains terminal metadata for 24 hours. Startup resumes eligible work and graceful shutdown drains claimed work before database disconnect.
- Delivery rechecks recipient membership, session revocation/version/expiry, mute/block settings, preferences, message visibility and the current registration fingerprint. Job rows carry identifiers and operational metadata; push credentials and previews are resolved at delivery. Matching conditional cleanup protects rotated registrations from stale 404/410 results. Live call alerts are skipped when signaling state is gone after a restart or call cancellation.
- The final migration was applied to an isolated MySQL 8 disposable pre-M19.4 schema containing user, message, scheduled-message and subscription fixtures. All fixture records were retained and Prisma reported zero schema drift. The backend TypeScript check and production build, six durable-queue tests, eleven push/scheduled/media/privacy/administration regressions and eleven frontend notification/push tests passed.
- Relay submission remains at-least-once within expiry and attempt limits; a crash between relay acceptance and recording success may produce another submission. Stable topics and notification IDs suppress presentation duplicates where supported. Live target migration, real VAPID delivery and external device acceptance remain pending. Active call signaling remains local to one backend process.

### M19.5 Secure Media Storage

- Verified exclusive temporary writes, file sync, hard-link publication without overwrite, and failure cleanup. New temporary filenames identify their final path. Attachment registration reserves the unique path before writing and commits with the published file; uncertain commits leave recoverable files.
- Added configurable free-space protection and bounded upload concurrency before JSON body parsing, with capacity rechecks before writing and slot release after completion, parse failure or disconnect. Production requires a provisioned absolute private local directory outside the project; POSIX ownership/mode checks and Windows canonical path/junction checks prevent unsafe paths. Existing attachment paths remain relative to the configured root.
- Extended explicit dry-run/apply cleanup with a 24-hour grace period for recognized temporary and unregistered validated files. Locking reads protect in-flight registrations, and reference checks preserve attached media, legacy references and ambiguous files. Legacy unregistered storage remains subject to manual provenance review.
- All five focused storage tests, 13 attachment/advanced-messaging/scheduled-media regressions, 14 targeted configuration tests and two production-routing tests passed on isolated storage and disposable MySQL where required. Windows atomic publishing, collision cleanup, junction rejection, disk admission, aborted upload release and stale recovery were exercised. Final backend TypeScript check and build passed. No schema change or new dependency.
- Target deployment still requires provisioning and verifying the persistent volume, Windows ACLs where applicable, and filesystem hard-link/power-loss behavior. Free-space reservations and concurrency are process-local. Cleanup remains an explicit operator operation.

### M19.6 Database Backup and Recovery

- Added native MySQL 8 encrypted database/media backup, authenticated manifests and integrity checks, reference/size validation, explicit writer quiescence, and configurable retention candidate reporting. Restore is restricted to empty disposable schemas on a different MySQL server identity with separate empty media storage.
- The recovery regression passed against two independently initialized loopback MySQL instances. A seeded database and private media file were restored, source and nonempty-target restores were rejected, and modified ciphertext failed verification. No live database was used.
- The README documents private options files, backup-key custody, recovery rehearsal and retention. Production backup scheduling, ACLs, off-host copies and authorized recovery cutover remain operator acceptance tasks.

### M19.7 Health, Logging and Monitoring

- Added structured JSON operational events with allowlisted event names and bounded fields. Arbitrary errors, URLs, request bodies, headers and credential-like fields are not serialized. HTTP, AI, worker and bounded server error counters are exposed through local-only `/metrics`.
- `/health` and `/ready` reject non-loopback and forwarded requests. Readiness checks database access, media storage capacity, the durable push-job table and worker heartbeats; responses are uncached and probe work is bounded/cached briefly. Caddy also blocks these diagnostic routes publicly.
- Focused health/redaction and M19.3 routing tests passed against a disposable local MySQL schema. Backend build passed earlier in this milestone. These checks verify application behavior locally; public proxy reachability, hosting telemetry collection and alert thresholds remain deployment-specific.

### M19.8 CI/CD Automation

- Added `.github/workflows/quality.yml` for locked dependency installation, automated backend and frontend tests, isolated MySQL schemas, encrypted backup and recovery verification, TypeScript, lint, production builds and dependency security audits.
- Replaced native GitHub runner MySQL initialization with two isolated MySQL 8.0.42 service containers. These containers are used only for hosted CI; local development and production retain the native Node.js and MySQL architecture.
- Workflow permissions are limited to `contents: read`. The workflow uses synthetic CI-only database and JWT fixtures, with no production credentials or automatic deployment.
- Updated backend and frontend dependencies to resolve reported security vulnerabilities. Local npm audits against the official npm registry reported zero known vulnerabilities.
- Replaced the private Next.js proxy module import with the explicitly versioned `http-proxy-3` development dependency. Both production-routing tests passed locally without removing security assertions.
- GitHub-hosted workflow `Chatty quality checks #7` completed successfully on the `development` branch at commit `69a7ff1`, with a duration of 2 minutes 59 seconds.
- Hosted CI verification is complete. Automated production deployment remains intentionally unconfigured.

### M20 Final Quality Assurance

- The comprehensive local backend suite passed 157 tests against a disposable MySQL schema. The encrypted backup and restore test passed separately on clean source and target MySQL instances. Combined local backend result: 158 passed, zero failed.
- All 16 frontend session, notification, push-recovery and routing tests passed.
- Backend TypeScript/build, frontend TypeScript, ESLint and optimized production build passed.
- Offline vault browser verification passed, covering encryption, migration, passphrase unlock, file recovery and account isolation.
- Fresh disposable schemas were synchronized to the Prisma schema. M19.4 additive SQL migration compatibility was verified on isolated MySQL.
- Backend and frontend dependency security remediation was completed. Local npm audits reported zero known vulnerabilities, and the hosted quality workflow passed.
- AI provider behavior and push relay outcomes remain mocked in automated tests. Local database, Socket.IO and storage paths receive integration coverage.
- Final manual application acceptance, physical-device PWA and offline behavior, assistive technology, responsive visual review, representative performance baselines, live AI/VAPID/TURN and deployed HTTPS verification remain pending.

### M21 Deployment Readiness

- README includes native operator release, backup rehearsal, additive migration, application rollback and incident response procedures.
- `RELEASE_READINESS.md` records local verification, successful hosted CI evidence and outstanding production release gates.
- Hosted CI and dependency security verification blockers have been resolved.
- Caddy path, header and proxy behavior is covered by focused tests. Actual Caddy configuration parsing, certificate issuance, public TLS/WSS and external network acceptance remain unverified.
- Production hosting, persistent media storage, host ACLs, service supervision, monitoring alerts and off-host backup procedures require operator acceptance.
- Live database migration, real provider connectivity, VAPID delivery, cross-network TURN and physical-device verification remain pending.
- End-to-end message encryption has not been implemented. Encrypted offline storage must not be represented as end-to-end message encryption.
- Production recovery cutover requires a separately authorized operator process. The development recovery tool remains restricted to disposable MySQL environments.
- Release decision: **NOT READY for public production traffic.**
- Next phase: Chatty V1.0 final manual acceptance testing, production infrastructure provisioning, external service verification and explicit release approval.
