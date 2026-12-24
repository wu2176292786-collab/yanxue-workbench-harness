/**
 * Shared HTTP error type.
 *
 * The route layer (app.ts) turns `{ status, code, message }` into the API error
 * shape `{ error, message }`. It lives in its own module so non-route layers
 * (task/project orchestration) can signal 4xx outcomes — e.g. prompt validation
 * failures — without importing the Fastify app.
 */
export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
