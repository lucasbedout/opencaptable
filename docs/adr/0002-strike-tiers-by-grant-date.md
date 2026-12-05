# ADR-0002: Strike price comes from the grant date

- Status: Accepted

## Context

Employee option, BSPCE and BSA strike prices are set by the company's 409A (or equivalent fair
market value) valuation, not by investor round prices. A company usually has several tiers over
time: one strike before a valuation report, another after it.

The first version stored a default strike on every grant, whatever its date. Grants made after a
new valuation report were priced with the old strike, and nobody noticed until a data review.

## Decision

Strike tiers live in the `strike_tiers` row of `company_facts`: a list of
`{ roundName, beforeDate, strikePrice }`. The boundary of a tier is the date of the valuation
report that sets it. `getStrikePrice(grantDate, tiers)` in `lib/calculations.ts` is the only place
that maps a grant date to a strike.

## Consequences

- No strike price is hardcoded in API routes, columns or client code.
- Agents pass the strike written in the signed document. A mismatch with the tier is returned as
  a warning, so a wrong document or a wrong tier is caught early.
- When a new valuation report arrives, add a tier in `company_facts` (dated, audited). Existing
  grants keep their strike.
