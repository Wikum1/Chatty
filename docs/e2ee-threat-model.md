# End-to-end encryption design gate

Chatty currently uses server-readable messages and authorized media downloads. Transport encryption, session checks, database access controls, and encrypted backups address different threats from end-to-end encryption. The feature described here is a separate project.

## Trust and exposure

| Threat | Required design or control |
| --- | --- |
| Network observer, database or backup theft, curious relay | Clients encrypt content and attachment keys before upload. The backend stores ciphertext and routing metadata. Keys are generated and retained on endpoints. |
| Compromised identity or directory service | Bind an independent identity key to each device, verify contacts out of band, make device and key changes visible, and require a reviewed key-transparency design before relying on automated trust. |
| Lost device or former group member | Revoke the device, rotate group state, and cryptographically exclude it from future content. Previously downloaded plaintext and keys may still be present on that device. |
| Malicious or compromised client, web origin, or software update | A malicious endpoint or script on the web origin can see plaintext. Restrict script delivery, use a strong CSP, lock and review builds and dependencies, and protect release signing and hosting. Evaluate whether the web distribution threat meets required assurances. |
| Spam, abuse and moderation | Users may explicitly submit a limited evidence package. Administration requires scoped access and audit records. Bulk access to conversation content is outside the design. |
| Metadata exposure | Bound the retention of timestamps, account identifiers, group membership, traffic and abuse signals. Message-content encryption cannot hide all activity or IP information. |

## Architecture decisions to verify

- Evaluate the documented Signal protocol building blocks for one-to-one and asynchronous multi-device messaging, and MLS for groups. Choose maintained implementations with independent review, browser-compatible support, licensing, reproducible builds and published test vectors before choosing a wire format. [Signal protocol specifications](https://signal.org/docs/) · [IETF MLS RFC 9420](https://www.rfc-editor.org/rfc/rfc9420.html)
- Use an authenticated, versioned envelope. Bind ciphertext to the intended chat, devices and operation. Define retry, duplicate, ordering, history and membership-change behavior before writing migration code. Read receipts and presence are still sensitive metadata.
- Keep legacy conversations readable through the existing path. Introduce secure conversations explicitly and block silent fallback. Show a state change when device trust changes. Decide up front whether and how users move local history to a newly enrolled device.
- Use authenticated chunked media encryption supplied by a reviewed library. Transport may provide ranges over ciphertext. Plaintext download, blur previews and format inspection belong on clients that already hold keys. Expiry is a server and honest-client policy because recipients can keep copies.
- Move search to a local, per-account index. Summaries, smart reply, translation and transcription for encrypted conversations require informed, explicit sharing of selected plaintext, or a local implementation. Push uses a generic preview by default. Server-scheduled encrypted messages need explicit delivery and key-update semantics.
- Keep the first phase limited to messages and attachments. Separate end-to-end media protection for SFU calls from ordinary WebRTC transport. Evaluate applicable standards and independent interoperability before enabling secure group call claims.

## Acceptance before release

1. Get independent review of the threat model, library choice, key storage and device-enrollment flow.
2. Verify against protocol test vectors plus mixed-platform, multi-device and interrupted synchronization tests. Include replay, downgrade, compromised device, member removal, backup restore, lost keys, unexpected server key substitution and hostile update cases in the review.
3. Audit telemetry, notifications, report handling, attachment storage and cache paths for accidental plaintext. Use synthetic fixtures. Document visible metadata and unavailable functions.
4. Exercise rollback with existing accounts. Preserve protected content and surface incompatibility explicitly rather than silently weakening the conversation.
