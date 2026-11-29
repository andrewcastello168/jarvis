import { spawn } from 'node:child_process';
import { mkdtemp, open, rm, unlink, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { ApiError } from '../http';

const sampleRate = 16000;
export const maxSeconds = 60;
const maxPcm = (maxSeconds + 1) * sampleRate * 2;
const invalidAudio = () => new ApiError(422, 'VOICE_AUDIO', 'Record at least half a second of audible audio, up to 60 seconds.');

export function formatFor(mime: string | undefined) {
  switch (mime?.split(';')[0].trim().toLowerCase()) {
    case 'audio/mp4': case 'audio/m4a': case 'audio/x-m4a': return 'mov';
    case 'audio/webm': return 'matroska';
    case 'audio/wav': case 'audio/x-wav': return 'wav';
    default: throw new ApiError(415, 'VOICE_FORMAT', 'Use an M4A, WebM or WAV recording.');
  }
}

export async function readRecording(req: Request, max: number, signal: AbortSignal) {
  const length = req.headers['content-length'];
  const oversized = () => new ApiError(413, 'VOICE_SIZE', 'This recording is over the upload limit.');
  if (length && (!/^\d+$/u.test(length) || Number(length) > max)) throw oversized();
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity') {
    throw new ApiError(415, 'VOICE_FORMAT', 'Compressed HTTP request bodies are unsupported.');
  }
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = () => {
      req.off('data', read);
      req.off('end', end);
      req.off('error', abort);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => {
      cleanup();
      req.pause();
      reject(new ApiError(408, 'VOICE_UPLOAD_INTERRUPTED', 'The recording upload was interrupted.'));
    };
    const end = () => { cleanup(); resolve(Buffer.concat(chunks, size)); };
    const read = (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        cleanup();
        req.pause();
        reject(oversized());
      } else chunks.push(chunk);
    };
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    req.on('error', abort).on('end', end).on('data', read);
  });
}

function matches(bytes: Buffer, format: ReturnType<typeof formatFor>) {
  if (bytes.length < 16) return false;
  if (format === 'mov') return bytes.toString('ascii', 4, 8) === 'ftyp';
  if (format === 'matroska') return bytes.readUInt32BE(0) === 0x1a45dfa3;
  return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE';
}

export async function decodeRecording(bytes: Buffer, format: ReturnType<typeof formatFor>, signal: AbortSignal) {
  if (!matches(bytes, format)) throw invalidAudio();
  const stop = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const pcm = await decode(bytes, format, stop);
  const seconds = pcm.length / (sampleRate * 2);
  if (seconds < 0.5 || seconds > maxSeconds) throw invalidAudio();
  let power = 0;
  for (let i = 0; i < pcm.length; i += 2) power += pcm.readInt16LE(i) ** 2;
  if (Math.sqrt(power / (pcm.length / 2)) < 12) throw invalidAudio();

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return { wav: Buffer.concat([header, pcm]), durationMs: Math.round(seconds * 1000) };
}

// Phone recordings can put MP4 metadata at the end. Give FFmpeg an unlinked
// seekable descriptor and keep all other file/network protocols disabled.
async function decode(bytes: Buffer, format: ReturnType<typeof formatFor>, signal: AbortSignal) {
  const folder = format === 'mov' ? await mkdtemp(join(tmpdir(), 'jarvis-voice-')) : null;
  let seekable: FileHandle | undefined;
  try {
    if (folder) {
      const path = join(folder, 'recording');
      await writeFile(path, bytes, { mode: 0o600 });
      seekable = await open(path, 'r');
      await unlink(path);
    }
    signal.throwIfAborted();
    return await new Promise<Buffer>((resolve, reject) => {
      const args = ['-hide_banner', '-loglevel', 'error', '-xerror', '-max_alloc', '33554432', '-protocol_whitelist', seekable ? 'fd,pipe' : 'pipe',
        '-probesize', '1048576', '-threads', '1', '-f', format, ...(seekable ? ['-fd', '0', '-enable_drefs', '0'] : []), '-i', seekable ? 'fd:' : 'pipe:0', '-map', '0:a:0', '-vn', '-sn', '-dn',
        '-t', String(maxSeconds + 0.1), '-ar', String(sampleRate), '-ac', '1', '-f', 's16le', 'pipe:1'];
      const child = spawn('ffmpeg', args, { stdio: [seekable?.fd ?? 'pipe', 'pipe', 'ignore'], signal, killSignal: 'SIGKILL' });
      const chunks: Buffer[] = [];
      let length = 0;
      child.stdout?.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > maxPcm) child.kill('SIGKILL');
        else chunks.push(chunk);
      });
      child.stdin?.on('error', () => { /* A decoder may reject before reading all input. */ });
      child.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT'
        ? new ApiError(503, 'VOICE_DECODER', 'Recording processing is unavailable.') : invalidAudio()));
      child.once('close', code => {
        if (code === 0 && length <= maxPcm) resolve(Buffer.concat(chunks, length));
        else reject(invalidAudio());
      });
      child.stdin?.end(bytes);
    });
  } finally {
    await seekable?.close();
    if (folder) await rm(folder, { recursive: true, force: true });
  }
}
