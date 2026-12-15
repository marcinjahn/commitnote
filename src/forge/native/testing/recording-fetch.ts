export interface RecordedRequest {
  readonly method: string;
  readonly url: URL;
  readonly authorization: string | null;
  readonly contentType: string | null;
  readonly cache: RequestCache | undefined;
  /** The parsed body of a JSON request. */
  readonly json: unknown;
  /** The body of a raw bytes request. */
  readonly bytes: Uint8Array | undefined;
}

export type FakeResponder = (
  request: RecordedRequest,
) => Response | Promise<Response>;

/** A `fetch` that records every request and answers it with `respond`. */
export function recordingFetch(respond: FakeResponder): {
  readonly fetch: typeof fetch;
  readonly requests: readonly RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const body = init?.body;
    const request: RecordedRequest = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      authorization: headers.get("authorization"),
      contentType: headers.get("content-type"),
      cache: init?.cache,
      json: typeof body === "string" ? JSON.parse(body) : undefined,
      bytes: body instanceof Uint8Array ? body : undefined,
    };
    requests.push(request);
    return respond(request);
  };
  return { fetch: fakeFetch, requests };
}

export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

export function noContent(): Response {
  return new Response(null, { status: 204 });
}
