import pino from 'pino';

/** Structured logs with redaction. Raw transcripts, addresses and tokens are never logged. */
export function createLogger(level = 'info', name = 'kin') {
  return pino({
    name,
    level,
    redact: {
      paths: ['transcript', '*.transcript', 'password', '*.password', 'token', '*.token', '*.accessToken', '*.refreshToken', 'address', '*.address', 'details', '*.details', 'headers.cookie', 'headers.authorization'],
      censor: '[redacted]',
    },
  });
}
export type Logger = ReturnType<typeof createLogger>;
