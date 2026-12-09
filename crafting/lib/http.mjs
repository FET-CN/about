// API errors. Thrown anywhere in a handler; app.mjs renders them as `{ error, message, fields?, ...extra }`.

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (message, fields) => new HttpError(400, "invalid", message, fields ? { fields } : {});
export const notFound = (message = "找不到这个内容。") => new HttpError(404, "not_found", message);
