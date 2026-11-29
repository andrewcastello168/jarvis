export type Recording = { body: Blob | ArrayBuffer; contentType: string; bytes: number };

export interface AudioCapture {
  supported: boolean;
  level?: number;
  start(signal: AbortSignal): Promise<void>;
  finish(): Promise<Recording>;
  cancel(): Promise<void>;
}

export class CaptureFailure extends Error {
  constructor(readonly reason: 'denied' | 'hardware' | 'recording', message: string) {
    super(message);
  }
}
