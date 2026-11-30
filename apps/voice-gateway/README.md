# voice-gateway (reserved for release D)

Not built or deployed. Release D adds a long-running WSS service for Exotel's bidirectional VoiceBot
stream: caller verification (DTMF household PIN, outside the language model), audio format checks and
resampling, interruption handling, and the same `@kin/service` commands the browser uses. The Piper
TTS adapter in `@kin/voice` is the intended speech output. Validate transport with
exotel/Agent-Stream-echobot before adding shopping logic. See PRD section 19.
