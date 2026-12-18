/** Test helpers for adapters: build fetch Responses without a network. */
export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function xmlResponse(status: number, body: string): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/xml' } });
}

export function soap(operation: string, fields: Record<string, string>): string {
  const inner = Object.entries(fields)
    .map(([key, value]) => `<${key}>${value}</${key}>`)
    .join('');
  return `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${operation}>${inner}</${operation}></soap:Body></soap:Envelope>`;
}

export function context(): { signal: AbortSignal } {
  return { signal: new AbortController().signal };
}
