# Chatty calling architecture

Chatty uses a direct WebRTC connection for one-to-one calls. Socket.IO carries only call state, SDP, and ICE. The backend holds the invitation and endpoint binding in memory. Contact, block, and membership checks run under the existing chat lock. Both the authenticated session and the active browser endpoint must match before a candidate, answer, or hang-up is accepted. A callee can answer on any signed-in device. Its first accepted endpoint owns the media connection.

A single caller creates SDP offers. Media changes use audio and video transceivers created at negotiation, which let either endpoint replace tracks without racing to create another offer. The clients buffer ICE until the matching session description is ready. After signaling reconnects the caller starts an ICE restart. An expired call, blocked interaction, logout, or missed-call timeout clears the server invitation. The client stops tracks and closes the peer connection when it leaves the call.

Call history stores participant IDs, timestamps, initial mode, and outcome. It never stores media, SDP, candidates, or session identifiers. Active calls belong to one Socket.IO process. Restarting that process interrupts the call, and a hard process exit can lose the final history entry. Multi-instance calling needs shared call ownership and timeout state with an atomic update or a single authoritative call owner per ID. A socket adapter alone does not coordinate that state.

## Deployment

Apply the [additive call history migration](../backend/prisma/updates/20261205_call_history.sql) after the advanced messaging migration and before running this version of the backend. Validate it against a disposable schema, take a private backup, and obtain explicit approval before applying it to an existing environment.

Configurable ICE settings are server-only environment values.

- CHATTY_STUN_URLS is a comma-separated list of STUN URLs. The development default is Google's public STUN endpoint. Set an empty string to disable it.
- CHATTY_TURN_URLS is a comma-separated list of TURN URLs. TURN over UDP and TURN over TLS/TCP give clients different ways to connect.
- CHATTY_TURN_SECRET is the private coturn shared secret. Keep it on the API and relay servers. An authenticated browser receives only its expiring relay credential over HTTPS. Keep the shared secret, credentials, SDP, and candidate IPs out of logs, traces, screenshots, and public environment variables. Configure TURN destination restrictions, allocation and bandwidth quotas, and certificate renewal in the relay. [coturn configuration reference](https://github.com/coturn/coturn/blob/master/README.turnserver)

Deploy HTTPS, monitor connection time and failure rates in aggregate, and validate truly separate networks, a forced TURN relay, and mobile handoff before making production reliability claims. Browser device capabilities and policies determine which camera, screen, output-device, and picture-in-picture controls can run.

## Group calling feasibility

The current protocol binds a call to two participants. A group mesh would require each sender to upload a copy to every other participant, multiplying client uplink, encoders, and reconnection paths. Use a Selective Forwarding Unit for group calls. An SFU receives a publisher's media tracks and forwards suitable layers to subscribers. It needs no application-side transcoding for ordinary media forwarding. [mediasoup overview](https://mediasoup.org/documentation/overview/) · [mediasoup design](https://mediasoup.org/documentation/v3/mediasoup/design/)

A practical first version has an API-owned room identified by the group chat ID, short-lived scoped participant grants, and a server-side membership check for join, publish, subscribe, and rejoin. Remove a participant from the media room immediately after membership is revoked. Keep identity, invitation, and moderation on the existing API and keep RTP, DTLS, and congestion control on the SFU. Add host controls only after access, reconnect, and room termination are reliable.

Start with a single region and a small, explicitly limited room. Budget media egress from the sum of each viewer's subscribed bitrate. For example, 8 users each receiving 4 tracks at 500 kbps would need roughly 16 Mbps of SFU egress before protocol overhead, TURN relay traffic, or redundancy. Provision separate TURN capacity for restrictive networks, then measure CPU, egress, join latency, packet loss, reconnection, and cross-region quality under load. Distribute rooms over SFU workers and assign the region when creating a room. [mediasoup scalability guidance](https://mediasoup.org/documentation/v3/scalability/)

Implement in this order. First validate an SFU prototype and membership revocation with synthetic and physical devices. Then add small voice rooms, camera and screen-share tracks with adaptive subscriptions, and mobile/background behavior. Expand room limits after failure and load testing. Chatty continues to offer one-to-one calling in the meantime.
