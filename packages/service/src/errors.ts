export class ServiceError extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 500 | 501 | 502 | 503,
    public code: string,
    message: string,
    public data: unknown = null,
  ) {
    super(message);
  }
}
export const notFound = (what = 'not found') => new ServiceError(404, 'NOT_FOUND', what);
export const forbidden = (what = 'forbidden') => new ServiceError(403, 'FORBIDDEN', what);
export const conflict = (what: string, data: unknown = null) => new ServiceError(409, 'REVISION_CONFLICT', what, data);
export const unprocessable = (code: string, what: string, data: unknown = null) => new ServiceError(422, code, what, data);
