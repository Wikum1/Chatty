# Chatty calling architecture

Chatty uses the existing authenticated Socket.IO connection for group-call invitations, joining, and WebRTC negotiation. Audio and video travel using WebRTC. Ordinary groups support up to four participants. A device stays linked to its account, session, and generation while reconnecting. Account revocation, group removal, and blocking update call access. Channels use their existing broadcast membership model.

## Scaling beyond four participants

| Option | Strength | Cost |
| --- | --- | --- |
| Current WebRTC mesh | Uses the existing browser and signaling stack. A four-person room creates three peer connections per participant. | Each participant uploads to all other participants. Browser and mobile performance limit the room size. |
| Self-hosted LiveKit | Provides an SFU, browser SDKs, simulcast, room-scoped tokens, and integrated TURN support. | Adds a media service, certificates, open media ports, and a Redis deployment for multi-node operation. Each self-hosted room needs capacity on one node. [LiveKit SFU](https://docs.livekit.io/reference/internals/livekit-sfu/) [Self-hosted deployment](https://docs.livekit.io/transport/self-hosting/deployment/) |
| mediasoup | Integrates closely with Node.js and exposes RTP transports, producers, consumers, and worker routing. | Chatty would need to build and operate the room protocol, signaling, recovery, and cross-worker placement. [mediasoup design](https://mediasoup.org/documentation/v3/mediasoup/design/) [Scaling routers](https://mediasoup.org/documentation/v3/scalability/) |

If a larger call is needed, evaluate self-hosted LiveKit first. Keep account and group authorization in Chatty. Issue short-lived credentials for an opaque room only after checking current group membership and block state. Remove a participant from the media server on account revocation, group removal, or a conflicting block. Test credential replay, cross-room isolation, stale webhooks, reconnect, relay, and shutdown. Measure CPU, bandwidth, loss, and delay on real devices at 8 and 16 participants before raising the limit. Group-call media does not have a separately verified E2EE implementation.

## TURN and network checks

Configure a TURN service such as coturn with TURN REST authentication and the same secret in Chatty's server-only `CHATTY_TURN_SECRET`. Configure `CHATTY_TURN_URLS` with the relay endpoints and `CHATTY_STUN_URLS` with any discovery endpoints you operate. Keep the relay secret in service configuration and secrets storage. Limit publicly exposed relay ports to the configured range and apply peer-IP restrictions appropriate to the deployment. [coturn TURN server options](https://github.com/coturn/coturn/blob/master/README.turnserver)

Use `CHATTY_TURN_RELAY_ONLY=true` for verification with a configured relay. Connect from two networks, inspect WebRTC candidate-pair stats for a relay candidate, then test microphone, camera, reconnect, and leave over UDP and over TLS/TCP. The authenticated ICE API returns expiring credentials. Rotate the backend and relay secret together.

## Browser media features

Chatty requests browser noise suppression and echo cancellation and uses browser-native picture-in-picture when available. Camera effects run locally and load a pinned MediaPipe runtime and model from the Chatty origin. Live captions use a browser's on-device speech recognition for call audio tracks and require a supported language pack. The captions remain in the current panel. [WebRTC](https://www.w3.org/TR/webrtc/) [MediaPipe Image Segmenter](https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter?tab=Web) [On-device speech packs](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/install_static) [Speech from an audio track](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/start)
