import type http from 'node:http';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  CUSTOM_REQUEST_HEADER,
  CUSTOM_REQUEST_HEADER_VALUE,
} from '../shared/limits.ts';

export class PayloadTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Request body exceeded limit of ${maxBytes} bytes.`);
    this.name = 'PayloadTooLargeError';
    this.maxBytes = maxBytes;
  }
}

export class InvalidJsonError extends Error {
  constructor(message = 'Request body must be valid JSON.') {
    super(message);
    this.name = 'InvalidJsonError';
  }
}

export interface MutationGuardResult {
  ok: true;
}

export interface MutationGuardFailure {
  ok: false;
  statusCode: number;
  errorCode: string;
  message: string;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const BODY_CARRYING_METHODS = new Set(['POST', 'PUT', 'PATCH']);

export function buildContentSecurityPolicy(isDev: boolean, boundPort: number): string {
  const scriptSrc = isDev ? "'self' 'unsafe-inline'" : "'self'";
  const connectSrc = isDev ? `'self' ws://127.0.0.1:${boundPort}` : "'self'";

  return [
    "default-src 'none'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSrc}`,
    "form-action 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function buildAllowedHosts(boundPort: number): string[] {
  const withPort = `127.0.0.1:${boundPort}`;
  return boundPort === 80 ? [withPort, '127.0.0.1'] : [withPort];
}

/**
 * Enforces exact loopback `Host: 127.0.0.1:<port>` on every HTTP request, rejecting `localhost`,
 * bare `127.0.0.1` (unless port 80), wildcard hosts, and remote origins with `403 Forbidden`.
 */
export function validateRequestHost(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  boundPort: number,
): boolean {
  const expectedHost = boundPort === 80 ? '127.0.0.1' : `127.0.0.1:${boundPort}`;
  const allowedHosts = buildAllowedHosts(boundPort);
  if (req.headers.host !== undefined && allowedHosts.includes(req.headers.host)) {
    return true;
  }

  res.statusCode = 403;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(
    `Forbidden: Open the app via exact loopback URL http://${expectedHost}/ (received Host="${req.headers.host ?? ''}"). Non-loopback and localhost hosts are rejected.\n`,
  );
  return false;
}

/** Attaches anti-sniff, CSP, and no-store HTML headers without emitting any CORS headers. */
export function emitSecurityHeaders(
  res: http.ServerResponse,
  options: { isHtml: boolean; isDev: boolean; boundPort: number },
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (options.isHtml) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      buildContentSecurityPolicy(options.isDev, options.boundPort),
    );
  }
}

export function isMutatingMethod(method: string | undefined): boolean {
  return method !== undefined && MUTATING_METHODS.has(method.toUpperCase());
}

/**
 * Validates Origin, Sec-Fetch-Site (when present), custom X-Requested-With header, and JSON (or binary raster
 * for `/api/assets`) Content-Type on mutating API calls. Bodyless DELETE exempts Content-Type.
 */
export function validateMutationRequest(
  req: http.IncomingMessage,
  boundPort: number,
  options: { allowBinaryImage?: boolean } = {},
): MutationGuardResult | MutationGuardFailure {
  const method = (req.method ?? 'GET').toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return { ok: true };
  }

  const allowedOrigins = boundPort === 80 ? [`http://127.0.0.1`, `http://127.0.0.1:80`] : [`http://127.0.0.1:${boundPort}`];
  if (req.headers.origin === undefined || !allowedOrigins.includes(req.headers.origin)) {
    return {
      ok: false,
      statusCode: 403,
      errorCode: 'FORBIDDEN_ORIGIN',
      message: `Origin header must equal ${allowedOrigins[0]}.`,
    };
  }

  const secFetchSite = req.headers['sec-fetch-site'];
  if (secFetchSite !== undefined && secFetchSite !== 'same-origin') {
    return {
      ok: false,
      statusCode: 403,
      errorCode: 'FORBIDDEN_SEC_FETCH_SITE',
      message: 'Sec-Fetch-Site must be "same-origin".',
    };
  }

  const customHeader = req.headers[CUSTOM_REQUEST_HEADER];
  if (customHeader !== CUSTOM_REQUEST_HEADER_VALUE) {
    return {
      ok: false,
      statusCode: 403,
      errorCode: 'MISSING_REQUEST_HEADER',
      message: `Missing or invalid ${CUSTOM_REQUEST_HEADER} header.`,
    };
  }

  if (BODY_CARRYING_METHODS.has(method)) {
    const contentType = req.headers['content-type'];
    const trimmed = typeof contentType === 'string' ? contentType.trim().toLowerCase() : '';
    const isJson = /^application\/json(?:\s*;.*)?$/.test(trimmed);
    const isAllowedImage =
      options.allowBinaryImage === true &&
      ALLOWED_IMAGE_MIME_TYPES.some(
        (mime) => trimmed === mime || trimmed.startsWith(`${mime};`),
      );

    if (!isJson && !(options.allowBinaryImage === true && isAllowedImage)) {
      return {
        ok: false,
        statusCode: 415,
        errorCode: 'UNSUPPORTED_MEDIA_TYPE',
        message:
          options.allowBinaryImage === true
            ? 'Content-Type must be image/png, image/jpeg, or image/webp.'
            : 'Content-Type must be application/json.',
      };
    }
  }

  return { ok: true };
}

function readStreamWithLimit(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declaredLengthRaw = req.headers['content-length'];
    if (typeof declaredLengthRaw === 'string' && /^\d+$/.test(declaredLengthRaw.trim())) {
      const declaredLength = Number(declaredLengthRaw.trim());
      if (declaredLength > maxBytes) {
        req.resume();
        reject(new PayloadTooLargeError(maxBytes));
        return;
      }
    }

    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    let settled = false;

    const cleanup = (): void => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
    };

    const onData = (chunk: Buffer | string): void => {
      if (settled) {
        return;
      }
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      receivedBytes += buf.byteLength;
      if (receivedBytes > maxBytes) {
        settled = true;
        cleanup();
        req.resume();
        reject(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    };

    const onAborted = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new Error('Request stream aborted by client.'));
    };

    const onClose = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(new Error('Request stream closed before completion.'));
    };

    const onError = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('aborted', onAborted);
    req.on('close', onClose);
    req.on('error', onError);
  });
}

/** Streams and parses a JSON body while enforcing a hard `maxBytes` byte cap. */
export async function readJsonBodyWithLimit(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<unknown> {
  const buf = await readStreamWithLimit(req, maxBytes);
  const raw = buf.toString('utf8');
  if (raw.trim().length === 0) {
    throw new InvalidJsonError('Request body cannot be empty.');
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new InvalidJsonError('Request body is not valid JSON.');
  }
}

/** Streams a raw binary request body while enforcing a hard `maxBytes` byte cap. */
export async function readBinaryBodyWithLimit(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<Uint8Array> {
  return readStreamWithLimit(req, maxBytes);
}
