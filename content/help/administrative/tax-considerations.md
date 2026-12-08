---
title: "Tax considerations"
description: "When and how startup equity is taxed in the US and in France"
order: 3
tags: ["tax", "ISO", "NSO", "BSPCE", "BSA", "AGA"]
---

Equity tax is where most expensive mistakes happen. This is an overview of the main events, by country. It is not tax advice.

## The key moments

| Event | US (ISO) | US (NSO) | France (BSPCE) |
|-------|---------|---------|----------------|
| Grant | No tax | No tax | No tax |
| Vesting | No tax | No tax | No tax |
| Exercise | No regular tax. The spread counts for AMT | Spread taxed as ordinary income | No tax |
| Sale | Capital gains if holding periods are met | Capital gains on growth after exercise | Exercise gain and sale gain taxed separately |

The spread is the share value at exercise minus your strike price.

## United States

### ISOs (incentive stock options)

- No regular income tax at exercise. The spread counts toward the **alternative minimum tax** (AMT), which can mean a real tax bill in the year you exercise.
- **Qualifying sale**: more than 2 years after grant **and** more than 1 year after exercise. The whole gain is then a long-term capital gain.
- **Disqualifying sale**: sell earlier and the spread becomes ordinary income.
- Only $100,000 of ISOs (at grant date value) can first become exercisable per year. The rest are NSOs.
- Exercise more than 3 months after leaving and they are taxed as NSOs.
- The company sends you Form 3921. AMT is computed on Form 6251.

### NSOs (non-qualified stock options)

- The spread at exercise is ordinary income, with withholding if you are an employee.
- Growth after exercise is a capital gain: long-term if you hold more than one year.

### 83(b) and QSBS

- The **83(b) election** (within 30 days of receiving restricted stock) lets you be taxed at the start rather than at each vesting date. See [early exercise](/help/when-you-leave/early-exercise).
- **QSBS** (Section 1202) can exclude part or all of the gain on shares of a qualifying US C corporation. For stock acquired after 4 July 2025: 50% after 3 years, 75% after 4, 100% after 5, up to the greater of $15M or 10 times your basis. For options, the clock starts at exercise, not at grant.

IRS references: [stock options (Topic 427)](https://www.irs.gov/taxtopics/tc427), [Form 3921](https://www.irs.gov/forms-pubs/about-form-3921), [Form 6251](https://www.irs.gov/forms-pubs/about-form-6251). Summary: [US rules](https://opencaptable.dev/rules/us).

## France

### BSPCE

- No tax at grant or exercise. Tax is due when you sell.
- For shares subscribed from 1 January 2025, the gain is split:
  - **Exercise gain** (value at exercise minus exercise price): income tax at 12.8% with 3 or more years of tenure at the company when you sell (or the progressive scale on option), 30% with less than 3 years. Social levies on top.
  - **Sale gain** (sale price minus value at exercise): taxed as a capital gain, usually under the flat tax.
- Social levies on capital income are 18.6% in 2026.
- The 3-year test is your tenure at the company, not how long you held the shares.

Sources: [impots.gouv.fr on BSPCE](https://www.impots.gouv.fr/particulier/questions/jai-vendu-des-bons-de-souscription-de-parts-de-createurs-dentreprise-ou-bspce), [BOFiP on BSPCE](https://bofip.impots.gouv.fr/bofip/13155-PGP.html/identifiant=BOI-RSA-ES-20-40-10-20260528). See also [BSPCE explained](/help/the-basics/bspce-explained).

### BSA

- Usually taxed as a capital gain when you sell.
- If the subscription price was below the warrant's real value, the discount can be taxed as income.
- If you got the BSA through your job or role, part of the gain can be taxed as salary. The 2025 finance law created a specific regime for these management packages.

### AGA (free shares)

- The value of the shares when you acquire them is taxed as employment income, with rules that depend on when the plan was approved and on the amount.
- The company pays a 30% employer contribution on shares acquired from March 2025.

Summary: [France rules](https://opencaptable.dev/rules/france).

### Living in one country, working for a company in another

Your country of tax residence decides most of the tax. Moving abroad between grant and sale can split the gain between two countries. Get advice before you move.

## Practical tips

1. **Keep your dates**: grant date, start date, exercise date. They drive holding periods and tenure tests.
2. **Keep your valuations**: the share value on your exercise date matters for both US and French tax.
3. **Set money aside**: in the US, an NSO exercise or an ISO exercise with AMT can mean tax before you have any cash from a sale.
4. **Talk to a tax adviser** before exercising a large amount, before an exit, and before moving country.

_Not tax advice. Tax rules change and depend on your situation: check with a tax adviser._
