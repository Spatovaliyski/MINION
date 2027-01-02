import {
  buildUrl,
  errorBodySchema,
  OrcError,
  routes,
  type HttpMethod,
  type RouteInput,
  type RouteName,
  type RouteResponse,
} from '@orc/contracts';
import config from 'config';

/** A request that hangs would leave its hook loading for ever. */
export const REQUEST_TIMEOUT_MS = 30_000;

export interface RequestOptions {
  /** An aborted request rejects with the AbortError itself, not with an OrcError. */
  signal?: AbortSignal;
  /** For calls that wait on the person at the PC, such as an administrator prompt. */
  timeoutMs?: number;
}

export interface UploadOptions {
  /** As in `RequestOptions`. */
  signal?: AbortSignal;
  /** From 0 to 1. */
  onProgress?: (part: number) => void;
}

/** The input may be left out when the route has no required part. */
type CallArgs<N extends RouteName> = {} extends RouteInput<N>
  ? [input?: RouteInput<N>, options?: RequestOptions]
  : [input: RouteInput<N>, options?: RequestOptions];

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * Base class of every service. Sign-in is the HttpOnly device cookie, which page code never
 * sees. Every failure except the caller's own abort is an OrcError with a string code.
 */
export class HttpClient {
  protected readonly baseUrl: string;

  constructor(baseUrl: string = config.apiUrl) {
    this.baseUrl = baseUrl;
  }

  get<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('GET', path, undefined, options);
  }

  post<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>('POST', path, body, options);
  }

  put<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>('PUT', path, body, options);
  }

  patch<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
    return this.request<T>('PATCH', path, body, options);
  }

  delete<T>(path: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('DELETE', path, undefined, options);
  }

  /** What is no JSON, such as a picture. */
  async file(path: string): Promise<Blob> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, { credentials: 'same-origin', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (response.ok) return await response.blob();
    } catch {
      throw new OrcError('offline', 'MINION cannot be reached');
    }
    throw new OrcError(response.status === 404 ? 'not_found' : 'internal', `Unexpected response (${response.status})`);
  }

  /** A whole file. Not with fetch, which can't say how far it has come. */
  protected sendFile<T>(path: string, file: Blob, type: string, { signal, onProgress }: UploadOptions = {}): Promise<T> {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      const abort = () => request.abort();
      request.open('POST', `${this.baseUrl}${path}`);
      request.setRequestHeader('content-type', type);
      request.upload.onprogress = ({ loaded, total }) => onProgress?.(total > 0 ? loaded / total : 0);
      request.onerror = () => reject(new OrcError('offline', 'MINION cannot be reached'));
      request.onabort = () => reject(new DOMException('The upload was cancelled', 'AbortError'));
      request.onload = () => {
        try {
          resolve(this.read<T>(request.status, request.responseText));
        } catch (error) {
          reject(error as Error);
        }
      };
      request.onloadend = () => signal?.removeEventListener('abort', abort);
      signal?.addEventListener('abort', abort);
      request.send(file);
      if (signal?.aborted) abort();
    });
  }

  /** A route from the contracts, so method, path, input and response can't drift apart. */
  call<N extends RouteName>(name: N, ...[input, options]: CallArgs<N>): Promise<RouteResponse<N>> {
    const parts = (input ?? {}) as Parameters<typeof buildUrl<N>>[1] & { body?: unknown };
    return this.request<RouteResponse<N>>(routes[name].method, buildUrl(name, parts), parts.body, options);
  }

  private async request<T>(method: HttpMethod, path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS);
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      });
      text = await response.text();
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new OrcError('offline', 'MINION cannot be reached');
    }

    return this.read<T>(response.status, text);
  }

  private read<T>(status: number, text: string): T {
    const isOk = status >= 200 && status < 300;
    const data = parse(text);
    if (isOk && data !== undefined) return data as T;

    const failed = errorBodySchema.safeParse(data);
    if (!isOk && failed.success) {
      const { code, message, details } = failed.data.error;
      throw new OrcError(code, message, details);
    }
    // The daemon always sends an error body, so a bare 5xx comes from a proxy that
    // found nothing behind it (Vite, Tailscale Serve, a tunnel).
    if (status >= 500) throw new OrcError('offline', 'MINION cannot be reached');
    throw new OrcError('internal', `Unexpected response (${status})`);
  }
}
