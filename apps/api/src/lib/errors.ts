import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ApiErrorEnvelope } from '../../../../packages/contracts/src/index.ts';
import { logEvent } from './logger.ts';

export class AppError extends Error {
  public readonly status: ContentfulStatusCode;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: ContentfulStatusCode, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

export function toErrorResponse(err: unknown, requestId: string): { status: ContentfulStatusCode; body: ApiErrorEnvelope } {
  if (isAppError(err)) {
    const body: ApiErrorEnvelope = {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        requestId,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    };
    return { status: err.status, body };
  }

  // Never leak stack traces, SQL errors, or internal implementation details to callers
  logEvent('error', 'unhandled_api_error', {
    requestId,
    errorName: err instanceof Error ? err.name : typeof err,
    errorMessage: err instanceof Error ? err.message : String(err),
  });

  return {
    status: 500,
    body: {
      ok: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected server error occurred. Reference the requestId for support.',
        requestId,
      },
    },
  };
}
