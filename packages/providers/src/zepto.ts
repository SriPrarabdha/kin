/**
 * Experimental Zepto adapter. Every capability stays off until there is evidence for the specific
 * workflow (PRD section 15): an earlier test showed an app-cart mismatch and a free-text payable.
 */
import { NO_CAPABILITIES, ProviderError, type GroceryProvider, type ProviderCapabilities } from './types';

export const ZEPTO_ALLOWED_HOSTS = new Set(['mcp.zepto.co.in']);

export class ZeptoExperimentalProvider implements GroceryProvider {
  readonly id = 'zepto';
  readonly source = 'live' as const;
  capabilities(): ProviderCapabilities {
    return { ...NO_CAPABILITIES };
  }
  private off(): never {
    throw new ProviderError('CAPABILITY_DISABLED', 'Zepto adapter is experimental and disabled');
  }
  async listAddresses() {
    return this.off();
  }
  async search() {
    return this.off();
  }
  async readCart() {
    return this.off();
  }
  async quote() {
    return this.off();
  }
  async applyCart() {
    return this.off();
  }
}
