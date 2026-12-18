import { Inject, Injectable } from '@nestjs/common';
import type { BillerAdapter } from '../domain/biller-adapter.js';

/** Multi-provider token: the list of every registered biller adapter. */
export const BILLER_ADAPTERS = Symbol('BILLER_ADAPTERS');

/** Picks the adapter for a biller code. Adding a biller = new adapter + register it in the module. */
@Injectable()
export class BillerAdapterRegistry {
  private readonly adapters = new Map<string, BillerAdapter>();

  constructor(@Inject(BILLER_ADAPTERS) adapters: readonly BillerAdapter[]) {
    for (const adapter of adapters) {
      const code = adapter.billerCode.toUpperCase();
      if (this.adapters.has(code)) {
        throw new Error(`Duplicate biller adapter registered for ${code}`);
      }
      this.adapters.set(code, adapter);
    }
  }

  find(billerCode: string): BillerAdapter | undefined {
    return this.adapters.get(billerCode.toUpperCase());
  }

  codes(): string[] {
    return [...this.adapters.keys()];
  }
}
