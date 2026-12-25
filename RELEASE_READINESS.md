# Chatty release readiness

**Decision: NOT READY for public production traffic.**
Review date: 2026-12-25. This report reflects local evidence only. No commit,
push, deployment, live database access or existing media mutation was performed.

## Verified locally

- Backend: 157 tests passed on a disposable MySQL schema. The recovery test
  passed separately against clean source and target disposable MySQL servers.
  Combined result: 158 passed, zero failed.
- Frontend: all 16 Node test cases passed, covering session handling, media
  proxying, notification and push recovery, and same-origin routing.
- Backend TypeScript/build and frontend TypeScript, ESLint and optimized build
  passed. M19.4 SQL migration compatibility was previously verified against
  isolated MySQL. M19.6 restore verification used a separate disposable server
  and temporary media directory.
- Production proxy security behavior is covered by loopback tests and static
  Caddyfile assertions. Internal health routes reject forwarded requests.

## Release gates still open

- The GitHub Actions workflow has not run on GitHub. Local `npm audit` could not
  reach either the configured mirror or npm registry; advisory results are
  unknown.
- Caddy is not installed in this environment. The Caddy parser, real TLS,
  public HTTPS/WSS, DNS and deployed proxy reachability are unverified.
- AI and push relay tests use mocked provider responses. Real AI credentials,
  VAPID delivery, external TURN and cross-network calls have not been tested.
- Physical-device PWA installation, long offline sessions, accessibility with
  assistive technology, visual responsive review and representative performance
  baselines remain unverified.
- The production persistent volume, host ACLs, service supervision, monitoring
  alerts, off-host backup copies and authorized production recovery process
  require host-operator acceptance.

## Before opening public traffic

1. Require a successful hosted CI run and clean dependency advisory review.
2. Rehearse all additive SQL updates and encrypted database/media restoration
   on disposable databases and media directories; retain the recovery key
   separately.
3. Provision the private persistent media volume and native Node.js service;
   validate Caddy on the host and confirm private backend binding.
4. Complete public HTTPS/WSS, real provider, VAPID, TURN, device, accessibility
   and responsive checks. Record results before release approval.

The development recovery utility refuses production schemas by design. Any
production restoration or cutover must use a separately authorized operator
procedure; no destructive in-place rollback is documented.
