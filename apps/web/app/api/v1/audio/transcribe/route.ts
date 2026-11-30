import { sniffAudio } from '@kin/voice';
import { json, route } from '@/lib/server';

export const runtime = 'nodejs';

/**
 * Optional server transcription. Release A uses browser recognition; this route validates uploads
 * (type, real format, 10 MB cap) and reports that no server STT adapter is configured.
 * Audio is kept in memory only and never logged or stored.
 */
export const POST = route(async ({ req, deps }) => {
  const form = await req.formData();
  const file = form.get('audio');
  if (!(file instanceof Blob)) return json({ error: 'AUDIO_REQUIRED', message: 'multipart field "audio" is required' }, { status: 422 });
  const bytes = new Uint8Array(await file.arrayBuffer());
  const check = sniffAudio(bytes, file.type);
  if (!check.ok) return json({ error: 'AUDIO_INVALID', message: check.reason }, { status: 422 });
  if (deps.cfg.STT_MODE !== 'server') return json({ error: 'STT_NOT_CONFIGURED', message: 'server transcription is not enabled; use browser recognition or typed input' }, { status: 501 });
  return json({ error: 'STT_NOT_CONFIGURED', message: 'no server STT adapter is installed in this build' }, { status: 501 });
}, { mutation: true });
