import { describe, expect, it } from 'vitest';
import { assertAllowedEndpoint, ProviderError, SwiggyProvider, ZeptoExperimentalProvider, type McpLike } from '@kin/providers';
import { loadConfig } from '@kin/service';

const ctx = { householdId: 'h', accountId: 'a', providerId: 'swiggy', shopperId: 'u', providerAddressId: 'addr', addressVersion: 1, operationId: 'op' };

function mock(tools: string[], results: Record<string, unknown>): McpLike & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async listTools() {
      return { tools: tools.map((name) => ({ name, inputSchema: { type: 'object' } })) };
    },
    async callTool({ name }) {
      calls.push(name);
      return name in results ? { structuredContent: results[name] } : { content: [{ type: 'text', text: 'free text total ₹287' }] };
    },
  };
}

describe('Swiggy adapter gates (B01, B05)', () => {
  it('only official hosts are accepted', () => {
    expect(() => assertAllowedEndpoint('https://mcp.swiggy.com/im')).not.toThrow();
    expect(() => assertAllowedEndpoint('https://evil.example/im')).toThrow();
    expect(() => assertAllowedEndpoint('http://mcp.swiggy.com/im')).toThrow();
  });

  it('checkout, confirm_order and clear_cart are unreachable even if the server offers them', async () => {
    const server = mock(['search_products', 'get_cart', 'update_cart', 'checkout', 'confirm_order', 'clear_cart'], {});
    const p = new SwiggyProvider({ url: 'https://mcp.swiggy.com/im', liveCartWrites: false }, async () => server);
    const d = await p.discover(ctx);
    expect(d.allowed.sort()).toEqual(['get_cart', 'search_products', 'update_cart']);
    expect(p.capabilities().checkout).toBe(false);
    expect('checkout' in p && typeof (p as { checkout?: unknown }).checkout).toBe(false);
    await expect((p as unknown as { call: (c: unknown, n: string, a: object) => Promise<unknown> }).call(ctx, 'clear_cart', {})).rejects.toMatchObject({ kind: 'CAPABILITY_DISABLED' });
    await expect((p as unknown as { call: (c: unknown, n: string, a: object) => Promise<unknown> }).call(ctx, 'update_cart', {})).rejects.toMatchObject({ kind: 'CAPABILITY_DISABLED' });
    expect(server.calls).toEqual([]);
  });

  it('free text is not authoritative money: missing structured content is SCHEMA_CHANGED', async () => {
    const p = new SwiggyProvider({ url: 'https://mcp.swiggy.com/im', liveCartWrites: false }, async () => mock(['get_cart'], {}));
    await expect(p.readCart(ctx)).rejects.toBeInstanceOf(ProviderError);
    await expect(p.readCart(ctx)).rejects.toMatchObject({ kind: 'SCHEMA_CHANGED' });
  });

  it('an existing external cart blocks replacement (B02)', async () => {
    const p = new SwiggyProvider({ url: 'https://mcp.swiggy.com/im', liveCartWrites: true }, async () => mock(['get_cart'], { get_cart: { items: [{ id: 'x', name: 'Someone else’s item', quantity: 1, price: 50 }] } }));
    await expect(p.applyCart(ctx, { desired: { requestId: 'r', basketRevision: 1, lines: [] }, expectedFingerprint: null })).rejects.toMatchObject({ kind: 'CART_CONFLICT' });
  });

  it('Zepto stays fully disabled', async () => {
    const z = new ZeptoExperimentalProvider();
    expect(Object.values(z.capabilities()).some(Boolean)).toBe(false);
    await expect(z.search()).rejects.toMatchObject({ kind: 'CAPABILITY_DISABLED' });
  });

  it('startup refuses inconsistent configuration', () => {
    const base = { DATABASE_URL: 'postgres://x', BETTER_AUTH_SECRET: 'a'.repeat(40), BETTER_AUTH_URL: 'http://127.0.0.1:3000', TOKEN_ENCRYPTION_KEY: 'b'.repeat(40) };
    expect(() => loadConfig({ ...base, LIVE_CHECKOUT_ENABLED: 'true' } as NodeJS.ProcessEnv)).toThrow(/LIVE_CHECKOUT_ENABLED/);
    expect(() => loadConfig({ ...base, PROVIDER_MODE: 'live', ENABLED_PROVIDERS: 'swiggy', DEMO_CONTROLS_ENABLED: 'true' } as NodeJS.ProcessEnv)).toThrow(/DEMO_CONTROLS_ENABLED/);
    expect(() => loadConfig({ ...base, SWIGGY_MCP_URL: 'https://proxy.example/im' } as NodeJS.ProcessEnv)).toThrow(/official host/);
    expect(loadConfig(base as NodeJS.ProcessEnv).demo).toBe(true);
  });
});
