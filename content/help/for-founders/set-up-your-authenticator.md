---
title: "Set up your authenticator"
description: "Owners and admins need an authenticator app before changing the cap table or opening documents"
order: 2
tags: ["founders", "security", "2FA", "authenticator"]
---

A cap table holds salaries, ownership and signed contracts. So OpenCaptable asks owners and admins for a second factor before they can change anything sensitive.

## Who needs it

**Owners and admins.** You must turn on an authenticator app before you can:

- Change the cap table
- Open documents

Employees who only view their own grants do not need it.

## What you need

Any authenticator app that supports time-based codes (TOTP), for example:

- 1Password
- Google Authenticator
- Authy

## How to set it up

1. Open OpenCaptable. When you first try to change the cap table or open a document, you are asked to set up an authenticator.
2. In your authenticator app, add a new account and **scan the QR code** on screen. If you cannot scan it, **type the key** shown under the code instead.
3. Your app now shows a **6-digit code** that changes every 30 seconds.
4. Enter the code in OpenCaptable to confirm.

That's it.

## When you will be asked for a code

You enter a code again **in each new session**, before your first sensitive action.

## Tips

- Use an app that backs up your codes (1Password, or Authy with backup on). If you lose your phone, you keep access.
- Each admin sets up their own authenticator. Do not share one between people.
