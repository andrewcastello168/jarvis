import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';

export class ApiError extends HttpException {
  constructor(status: number, code: string, message: string, fields?: { path: string; message: string }[], traceId?: string) {
    super({ code, message, ...(fields ? { fields } : {}), ...(traceId && { traceId }) }, status);
  }
}

export function validate<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Check the submitted fields.', result.error.issues.map(issue => ({
      path: issue.path.join('.'), message: issue.message,
    })));
  }
  return result.data;
}

@Catch()
export class ErrorResponseFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof ApiError) {
      response.status(error.getStatus()).json({ error: error.getResponse() });
      return;
    }
    const status = error instanceof HttpException ? error.getStatus() : 500;
    response.status(status).json({ error: {
      code: status === 404 ? 'NOT_FOUND' : status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR',
      message: status === 404 ? 'This route does not exist.' : status >= 500 ? 'Unable to complete the request.' : 'The request could not be processed.',
    } });
  }
}

export type AuthenticatedRequest = Request & { identity: { userId: string; familyId: string } };

export async function withinRequest<T>(response: Response, milliseconds: number, work: (signal: AbortSignal) => Promise<T>) {
  const closed = new AbortController();
  const disconnect = () => { if (!response.writableEnded) closed.abort(); };
  response.once('close', disconnect);
  if (response.destroyed) closed.abort();
  try {
    return await work(AbortSignal.any([closed.signal, AbortSignal.timeout(milliseconds)]));
  } finally {
    response.off('close', disconnect);
  }
}
