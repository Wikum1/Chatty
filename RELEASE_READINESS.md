# Chatty release readiness

**Decision: NOT READY for public production traffic.**

Review date: 2026-12-25.

Local verification and hosted CI verification have been completed. Production deployment and external service acceptance remain pending.

## Verified locally

- Backend: 157 tests passed on a disposable MySQL schema. The recovery test passed separately against clean source and target disposable MySQL servers. Combined result: 158 passed, zero failed.
- Frontend: all 16 Node test cases passed, covering session handling, media proxying, notification and push recovery, and same-origin routing.
- Backend TypeScript/build and frontend TypeScript, ESLint and optimized build passed.
- M19.4 SQL migration compatibility was verified against isolated MySQL.
- M19.6 restore verification used a separate disposable server and temporary media directory.
- Production proxy security behavior is covered by loopback tests and static Caddyfile assertions. Internal health routes reject forwarded requests.
- Offline vault browser verification passed, covering encryption, migration, passphrase unlock, file recovery and account isolation.
- Backend and frontend dependency security remediation was completed. Local npm audits reported zero known vulnerabilities.
- Production routing tests passed after replacing the private Next.js proxy import with a standalone development dependency.

## Verified hosted CI

- Workflow: Chatty quality checks #7.
- Branch: development.
- Commit: 69a7ff1.
- Result: SUCCESS.
- Duration: 2 minutes 59 seconds.
- Hosted quality gates cover isolated MySQL initialization, database recovery, automated backend and frontend tests, TypeScript checks, linting, production builds and dependency security audits.
- Hosted CI is no longer an outstanding release blocker.

Evidence: https://github.com/Wikum1/Chatty/actions

Individual hosted test counts and advisory details should be retained from the successful workflow logs.

## Release gates still open

- Complete final manual application acceptance testing.
- Validate Caddy configuration, real TLS, public HTTPS/WSS, DNS and deployed proxy reachability.
- Verify real AI provider credentials, VAPID delivery, external TURN and cross-network calls.
- Verify physical-device PWA installation, long offline sessions, accessibility with assistive technology, responsive behavior and representative performance baselines.
- Validate production persistent storage, host ACLs, service supervision, monitoring alerts and off-host backup copies.
- Rehearse the authorized production database migration and recovery procedure.
- Obtain explicit production release approval.

## Before opening public traffic

1. Maintain successful hosted CI and clean dependency advisory checks.
2. Rehearse all additive SQL updates and encrypted database/media restoration on disposable databases and media directories; retain the recovery key separately.
3. Complete final manual application acceptance testing.
4. Provision the private persistent media volume and native Node.js services.
5. Validate Caddy on the production host and confirm private backend binding.
6. Complete public HTTPS/WSS, real provider, VAPID, TURN, device, accessibility, responsive and performance checks.
7. Record final verification evidence and obtain release approval.

## Deployment status

- Source repository: published.
- Hosted continuous integration: verified.
- Automated production deployment: not configured.
- Public production deployment: not performed.
- Production database migration: pending authorization.
- End-to-end message encryption: not implemented. Offline vault encryption must not be represented as end-to-end encryption.

The development recovery utility refuses production schemas by design. Any production restoration or cutover must use a separately authorized operator procedure; no destructive in-place rollback is documented.
