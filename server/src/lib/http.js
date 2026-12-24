export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const notFound = (what = 'That page') => new HttpError(404, 'NOT_FOUND', `${what} doesn't exist.`);
export const conflict = (message, extra) => new HttpError(409, 'CONFLICT', message, extra);

export function validationError(fields, message = 'Check the highlighted fields.') {
  return new HttpError(422, 'VALIDATION', message, { fields });
}

/** Parse with a zod schema; on failure throw a 422 with one message per field path. */
export function parse(schema, data) {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const fields = {};
  for (const issue of result.error.issues) {
    const key = issue.path.join('.') || '_';
    if (!fields[key]) fields[key] = issue.message;
  }
  throw validationError(fields);
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
  }
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: 'The file is larger than 2 MB.' } });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'The request body is not valid JSON.' } });
  }
  // The database refused two bookings of one practitioner or room at the same time (migration 047).
  if (err?.code === '23P01') {
    return res.status(409).json({ error: { code: 'TAKEN', message: 'That time was just taken. Choose another.' } });
  }
  // A file that isn't there (an uploaded logo since removed): a plain 404, not a server error.
  if (err?.status === 404 && err.expose === false) {
    return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
  }
  console.error(err);
  res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Something went wrong on our side. Try again.' } });
}

export const clientIp = (req) => req.ip || req.socket?.remoteAddress || null;

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
