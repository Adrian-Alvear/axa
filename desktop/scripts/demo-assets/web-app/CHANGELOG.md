# Changelog

## 2.4.0-beta.0

### New
- **Usage-based plans** on the pricing page, with a monthly / yearly toggle (yearly saves 20%).
- Checkout shows the yearly discount before you pay.
- The API console shows per-key `RateLimit-Remaining` headers.

### Fixed
- Plan cards no longer overflow on 360 px screens.
- `Pay` stays disabled until the card form is valid.

| Check | Result |
|---|---|
| Unit tests | 214 passed |
| E2E (Playwright) | 38 passed |
| Bundle size | 412 kB (−3%) |

## 2.3.2
- Fixed the dark-mode contrast of the plan badges.
