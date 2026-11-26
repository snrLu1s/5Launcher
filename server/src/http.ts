export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (message: string) => new ApiError(400, "bad_request", message);
export const forbidden = (message = "Not allowed.") => new ApiError(403, "forbidden", message);
export const notFound = (message = "Not found.") => new ApiError(404, "not_found", message);

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

export function errorResponse(error: ApiError): Response {
  return json({ code: error.code, message: error.message }, error.status);
}

export const MAX_BODY_BYTES = 3 * 1024 * 1024;

export async function readJson<T>(request: Request): Promise<T> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) throw new ApiError(413, "too_large", "Request is too large.");
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new ApiError(413, "too_large", "Request is too large.");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw badRequest("Body must be JSON.");
  }
}

export function text(value: unknown, field: string, { min = 1, max = 64 } = {}): string {
  if (typeof value !== "string") throw badRequest(`${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max || /[\u0000-\u001f]/.test(trimmed)) {
    throw badRequest(`${field} must be ${min}-${max} characters.`);
  }
  return trimmed;
}

export const now = () => Math.floor(Date.now() / 1000);
