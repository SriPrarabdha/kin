# Release B: Swiggy cart pilot (status)

Release B is a real integration, not another mock. It must end with **"Cart ready for review. No order
has been placed."** None of it has been run against a live account from this repository.

## In place now

* `packages/providers/src/swiggy.ts`
  * Only `https://mcp.swiggy.com/...` is accepted; startup refuses any other `SWIGGY_MCP_URL`.
  * Tool discovery keeps a SHA-256 fingerprint of the allowlisted schemas for contract tests.
  * Allowlist: `search_products`, `get_cart`, `get_payment_options`, address reads, and `update_cart`
    only when `LIVE_CART_WRITES_ENABLED=true`. `checkout`, `confirm_order`, `clear_cart` and address
    deletion are refused before any network call, whatever the server advertises (unit-tested, B05).
  * Results must be `structuredContent` matching the expected shape; free text is never money
    (`SCHEMA_CHANGED`). Read retries are bounded; write failures become `UNKNOWN_WRITE_OUTCOME`.
  * An existing cart with items Kin did not add stops the flow with `CART_CONFLICT` (B02).
* `LIVE_CHECKOUT_ENABLED` must be false; startup refuses otherwise. With a live provider the guarded
  confirmation ends in `CART_REVIEW_COMPLETE`, never `SUBMITTING`.
* Per-account encrypted token storage (`provider_accounts.token_ciphertext`, AES-256-GCM, key ID).
* `/settings/providers` shows connection states and capability flags.

## Still to build (milestone 5)

1. OAuth with PKCE through the MCP client's `OAuthClientProvider`, backed by `provider_accounts`
   (state validation, exact registered redirect `PROVIDER_OAUTH_REDIRECT_BASE`, expiry recovery).
   `/api/v1/providers/swiggy/connect` currently returns 409 in demo mode and 501 in live mode.
2. Explicit address selection mapped to `provider_address_id` (never the first address silently).
3. Catalogue normalisation: Swiggy items carry no structured pack size, so pack and variant must be
   confirmed with the parent; never infer them from a product name.
4. Mutation plan for whole-cart `update_cart` built only from a fresh, reconciled cart, serialised
   per account by the operation lease.
5. A bounded smoke test on the account holder's own account and address, checking the cart in the
   Instamart app, stopping before checkout. Record results without personal details.
