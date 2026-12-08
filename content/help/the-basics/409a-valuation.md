---
title: "409A valuation"
description: "How US startups set the fair market value of common stock, and why it sets your strike price"
order: 6
tags: ["409A", "valuation", "FMV", "US"]
---

A **409A valuation** is an independent appraisal of the fair market value (FMV) of a US private company's common stock. The name comes from Section 409A of the US tax code.

This article covers the US. French companies do not use 409A; see [strike price](/help/the-basics/strike-price) for how BSPCE prices are set.

## Why it matters

US companies must grant options with a strike price at or above FMV on the grant date. If the strike price is too low, the options can count as deferred compensation under Section 409A. The holder can then owe income tax early, plus an extra 20% tax and interest. That is the holder's problem, not just the company's.

A 409A done by a qualified independent appraiser gives the company a "safe harbor": the IRS presumes the value is reasonable unless it can show otherwise.

## How it works

1. **The appraiser** looks at the company's financials, last funding round, market comparables and outlook.
2. **They value the whole company**, then allocate that value across share classes. Preferred shares get more value because of their rights.
3. **They apply discounts**, mainly a discount for lack of marketability (DLOM), because common shares in a private company are hard to sell.
4. **The result** is the FMV per common share.

## How long it lasts

A 409A is good for up to **12 months**, or until a material event, whichever comes first. Material events include a new funding round, a large change in revenue, or acquisition talks. After one of those, the company should get a new valuation before granting more options.

## Hypothetical example

| Item | Value |
|------|-------|
| Series A preferred price | $5.00 per share |
| 409A FMV per common share | $1.50 per share |
| Strike price for new grants | $1.50 |

The common share is worth less than the preferred share because it has fewer rights and cannot be sold easily. The gap varies a lot from company to company.

## What to check

- The 409A date your strike price is based on
- Whether a round closed after it. If so, ask whether new grants waited for a new valuation.

In OpenCaptable, your dashboard shows the strike price of each of your grants. More on the rules: [US rules](https://opencaptable.dev/rules/us).

_Not tax advice. Tax rules change and depend on your situation: check with a tax adviser._
