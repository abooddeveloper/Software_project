import { BillerUnavailableError } from '../../domain/biller-adapter.js';

export interface HttpAnswer {
  status: number;
  text: string;
}

/**
 * Sends one HTTP request to a biller. Network errors and aborts propagate (the gateway maps
 * them to NO_ANSWER); 5xx answers become BillerUnavailableError. Other statuses are returned
 * so each adapter can interpret them.
 */
export async function send(
  billerName: string,
  url: string,
  init: RequestInit & { signal: AbortSignal },
): Promise<HttpAnswer> {
  const response = await fetch(url, init);
  const text = await response.text();
  if (response.status >= 500) {
    throw new BillerUnavailableError(`${billerName} answered HTTP ${response.status}`);
  }
  return { status: response.status, text };
}

export function parseJson(billerName: string, answer: HttpAnswer): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(answer.text);
    if (typeof value === 'object' && value !== null) return value as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new BillerUnavailableError(
    `${billerName} sent an unreadable answer (HTTP ${answer.status})`,
  );
}

export function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function baseUrl(value: string | undefined, fallback: string): string {
  return (value ?? fallback).replace(/\/+$/, '');
}
