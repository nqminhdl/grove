import type http from 'node:http';
import { CUSTOM_REQUEST_HEADER, CUSTOM_REQUEST_HEADER_VALUE } from '../shared/limits.ts';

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

/**
 * Enforces exact loopback `Host: 127.0.0.1:<port>` on every HTTP request, rejecting `localhost`,
 * bare `127.0.0.1`, wildcard hosts, and remote origins with `403 Forbidden`.
 */
export function validateRequestHost(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  boundPort: number,
): boolean {
  const expectedHost = `127.0.0.1:${boundPort}`;
  if (req.headers.host === expectedHost) {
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
 * Validates Origin, Sec-Fetch-Site (when present), custom X-Requested-With header, and JSON Content-Type
 * on mutating API calls. Bodyless DELETE exempts Content-Type while preserving Origin/header checks.
 */
export function validateMutationRequest(
  req: http.IncomingMessage,
  boundPort: number,
): MutationGuardResult | MutationGuardFailure {
  const method = (req.method ?? 'GET').toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return { ok: true };
  }

  const expectedOrigin = `http://127.0.0.1:${boundPort}`;
  if (req.headers.origin !== expectedOrigin) {
    return {
      ok: false,
      statusCode: 403,
      errorCode: 'FORBIDDEN_ORIGIN',
      message: `Origin header must equal ${expectedOrigin}.`,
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
    if (
      typeof contentType !== 'string' ||
      !/^application\/json(?:\s*;.*)?$/i.test(contentType.trim())
    ) {
      return {
        ok: false,
        statusCode: 415,
        errorCode: 'UNSUPPORTED_MEDIA_TYPE',
        message: 'Content-Type must be application/json.',
      };
    }
  }

  return { ok: true };
}

/**
 * Streams and parses a JSON body while enforcing a hard `maxBytes` byte cap even if
 * `Content-Length` is omitted or spoofed.
 */
export function readJsonBodyWithLimit(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<unknown> {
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
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim().length === 0) {
        reject(new InvalidJsonError('Request body cannot be empty.'));
        return;
      }
      try {
        resolve(JSON.parse(raw) as unknown);
      } catch {
        reject(new InvalidJsonError('Request body is not valid JSON.'));
      }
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
    req.on('error', onError);
  });
}
