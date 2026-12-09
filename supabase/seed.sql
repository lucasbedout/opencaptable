-- Local development seed: two fictitious companies, "Acme SAS" and "Globex SAS". Never real data.
-- Runs on `supabase db reset` (local only). Logins: password "acme-dev-only" for every user, for
-- local testing; magic links also work through the local mail catcher.
--
-- Both companies require MFA for admins. Alice (Acme owner) and Gaston (Globex owner) have a TOTP
-- factor already enrolled with the shared, local-only secret below, so tests and local testers can
-- compute codes:  OCTLOCALDEVONLYTOTPSECRETACMEXYZ  (base32, 30 s, 6 digits, SHA-1).
--
-- Zoé is a holder in BOTH companies (same login, one grant in each): the isolation tests use her to
-- prove a person in two companies only ever sees the active company's data.

-- Companies
INSERT INTO public.companies (id, name, short_name, country, currency, plan, require_mfa) VALUES
  ('aaaa0000-0000-4000-8000-00000000000a', 'Acme SAS', 'Acme', 'FR', 'EUR', 'free', true),
  ('bbbb0000-0000-4000-8000-00000000000b', 'Globex SAS', 'Globex', 'FR', 'EUR', 'free', true);

-- People (auth users + profiles)
INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data, confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, phone_change, phone_change_token, reauthentication_token)
SELECT '00000000-0000-0000-0000-000000000000', u.id::uuid, 'authenticated', 'authenticated', u.email, crypt('acme-dev-only', gen_salt('bf')), now(), now(), now(),
       '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', u.full_name), '', '', '', '', '', '', '', ''
FROM (VALUES
  ('11111111-1111-4111-8111-111111111111', 'alice@acme.test', 'Alice Martin'),
  ('22222222-2222-4222-8222-222222222222', 'bruno@acme.test', 'Bruno Petit'),
  ('33333333-3333-4333-8333-333333333333', 'chloe@acme.test', 'Chloé Durand'),
  ('44444444-4444-4444-8444-444444444444', 'david@acme.test', 'David Leroy'),
  ('55555555-5555-4555-8555-555555555555', 'gaston@globex.test', 'Gaston Lefort'),
  ('66666666-6666-4666-8666-666666666666', 'helene@globex.test', 'Hélène Roux'),
  ('77777777-7777-4777-8777-777777777777', 'igor@globex.test', 'Igor Blanc'),
  ('88888888-8888-4888-8888-888888888888', 'zoe@both.test', 'Zoé Morel')
) AS u(id, email, full_name);

INSERT INTO auth.identities (id, user_id, provider_id, identity_data, provider, created_at, updated_at, last_sign_in_at)
SELECT gen_random_uuid(), u.id, u.id::text, jsonb_build_object('sub', u.id::text, 'email', u.email), 'email', now(), now(), now()
FROM auth.users u WHERE u.email LIKE '%.test';

-- TOTP factors for the two owners (local-only secret, see the header).
INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
VALUES
  ('f1f1f1f1-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111', 'seed', 'totp', 'verified', now(), now(), 'OCTLOCALDEVONLYTOTPSECRETACMEXYZ'),
  ('f1f1f1f1-0000-4000-8000-00000000000b', '55555555-5555-4555-8555-555555555555', 'seed', 'totp', 'verified', now(), now(), 'OCTLOCALDEVONLYTOTPSECRETACMEXYZ');

INSERT INTO public.profiles (id, email, full_name, role)
SELECT id, email, raw_user_meta_data->>'full_name', 'user' FROM auth.users WHERE email LIKE '%.test';

-- status 'active': seed people already accepted (an invitation starts as 'invited').
INSERT INTO public.company_members (company_id, user_id, role, email, full_name, updated_by, changed_via, change_reason, status) VALUES
  ('aaaa0000-0000-4000-8000-00000000000a', '11111111-1111-4111-8111-111111111111', 'owner',  'alice@acme.test',    'Alice Martin',  'system:seed', 'seed', 'Seed data', 'active'),
  ('aaaa0000-0000-4000-8000-00000000000a', '22222222-2222-4222-8222-222222222222', 'holder', 'bruno@acme.test',    'Bruno Petit',   'system:seed', 'seed', 'Seed data', 'active'),
  ('aaaa0000-0000-4000-8000-00000000000a', '33333333-3333-4333-8333-333333333333', 'holder', 'chloe@acme.test',    'Chloé Durand',  'system:seed', 'seed', 'Seed data', 'active'),
  ('aaaa0000-0000-4000-8000-00000000000a', '44444444-4444-4444-8444-444444444444', 'holder', 'david@acme.test',    'David Leroy',   'system:seed', 'seed', 'Seed data', 'active'),
  ('aaaa0000-0000-4000-8000-00000000000a', '88888888-8888-4888-8888-888888888888', 'holder', 'zoe@both.test',      'Zoé Morel',     'system:seed', 'seed', 'Seed data', 'active'),
  ('bbbb0000-0000-4000-8000-00000000000b', '55555555-5555-4555-8555-555555555555', 'owner',  'gaston@globex.test', 'Gaston Lefort', 'system:seed', 'seed', 'Seed data', 'active'),
  ('bbbb0000-0000-4000-8000-00000000000b', '66666666-6666-4666-8666-666666666666', 'holder', 'helene@globex.test', 'Hélène Roux',   'system:seed', 'seed', 'Seed data', 'active'),
  ('bbbb0000-0000-4000-8000-00000000000b', '77777777-7777-4777-8777-777777777777', 'holder', 'igor@globex.test',   'Igor Blanc',    'system:seed', 'seed', 'Seed data', 'active'),
  ('bbbb0000-0000-4000-8000-00000000000b', '88888888-8888-4888-8888-888888888888', 'holder', 'zoe@both.test',      'Zoé M.',        'system:seed', 'seed', 'Seed data', 'active');

-- Company facts (round figures, obviously fictitious)
INSERT INTO public.company_facts (company_id, key, value, effective_date, source_document, note, created_by)
SELECT c.id, f.key, f.value::jsonb, f.effective_date::date, f.source, f.note, 'system:seed'
FROM public.companies c
CROSS JOIN (VALUES
  ('share_price', '100', '2025-06-01', 'seed: PV AGE 2025-06-01', 'Seed round price'),
  ('fmv_per_share', '40', '2025-07-01', 'seed: valuation report 2025-07-01', 'Fair market value'),
  ('valuation', '20000000', '2025-06-01', 'seed: PV AGE 2025-06-01', 'Post-money'),
  ('fully_diluted_shares', '200000', '2025-06-01', 'seed: cap table 2025-06-01', 'Fully diluted'),
  ('esop_pool_shares', '20000', '2025-06-01', 'seed: plan BSPCE 2025', 'Pool'),
  ('default_vesting', '{"cliffMonths":12,"totalMonths":48,"yearlyPercentages":[25,25,25,25]}', '2025-01-01', 'seed: plan BSPCE 2025', 'Linear 4 years'),
  ('strike_tiers', '[{"beforeDate":"2025-07-01","strikePrice":10,"roundName":"Pre-seed"},{"beforeDate":null,"strikePrice":40,"roundName":"Seed"}]', '2025-07-01', 'seed: board minutes 2025-07-01', 'Strike tiers'),
  ('funding_rounds', '[{"name":"Pre-seed","date":"2024-03","sharePrice":25,"valuation":4000000,"description":""},{"name":"Seed","date":"2025-06","sharePrice":100,"valuation":20000000,"description":""}]', '2025-06-01', 'seed: PV AGE 2025-06-01', 'Rounds'),
  ('projection_scenarios', '[{"label":"Today","valuation":20,"dilutionFromCurrent":0,"company":"","companyLogo":"","companyNote":"","emoji":"","color":"from-emerald-500 to-emerald-700"},{"label":"Series A","valuation":80,"dilutionFromCurrent":0.2,"company":"","companyLogo":"","companyNote":"","emoji":"","color":"from-sky-500 to-sky-700"}]', '2025-06-01', 'seed: illustrative', 'Scenarios')
) AS f(key, value, effective_date, source, note);
-- Globex has a different share price, so a leak would show.
INSERT INTO public.company_facts (company_id, key, value, effective_date, source_document, note, created_by) VALUES
  ('bbbb0000-0000-4000-8000-00000000000b', 'share_price', '7', '2025-08-01', 'Globex seed: PV AGE 2025-08-01', 'Globex round price', 'system:seed');

-- Grants
INSERT INTO public.allocations (id, company_id, user_id, grant_date, vesting_start_date, shares, equity_type, strike_price, subscription_price, status, grant_reference, source_document, change_reason, verified_at, updated_by, changed_via) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 'aaaa0000-0000-4000-8000-00000000000a', '22222222-2222-4222-8222-222222222222', '2025-03-01', '2025-03-01', 1200, 'BSPCE', 10, 0, 'signed',   'BSPCE 2025-1', 'Acme seed: grant letter Bruno', 'Seed data', now(), 'system:seed', 'seed'),
  ('aaaaaaaa-0000-4000-8000-000000000002', 'aaaa0000-0000-4000-8000-00000000000a', '33333333-3333-4333-8333-333333333333', '2025-09-15', '2025-09-15', 800,  'BSPCE', 40, 0, 'signed',   'BSPCE 2025-2', 'Acme seed: grant letter Chloé', 'Seed data', now(), 'system:seed', 'seed'),
  ('aaaaaaaa-0000-4000-8000-000000000003', 'aaaa0000-0000-4000-8000-00000000000a', '44444444-4444-4444-8444-444444444444', '2025-10-01', '2025-10-01', 300,  'BSA',   40, 1, 'promised', 'BSA 2025-1',   'Acme seed: advisor agreement David', 'Seed data', null, 'system:seed', 'seed'),
  ('aaaaaaaa-0000-4000-8000-000000000004', 'aaaa0000-0000-4000-8000-00000000000a', '88888888-8888-4888-8888-888888888888', '2025-04-01', '2025-04-01', 111,  'BSPCE', 10, 0, 'signed',   'BSPCE 2025-3', 'Acme seed: grant letter Zoé', 'Seed data', now(), 'system:seed', 'seed'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'bbbb0000-0000-4000-8000-00000000000b', '66666666-6666-4666-8666-666666666666', '2025-05-01', '2025-05-01', 5000, 'SO',    7,  0, 'signed',   'SO 2025-1',    'Globex seed: grant letter Hélène', 'Seed data', now(), 'system:seed', 'seed'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'bbbb0000-0000-4000-8000-00000000000b', '77777777-7777-4777-8777-777777777777', '2025-06-01', '2025-06-01', 2500, 'SO',    7,  0, 'signed',   'SO 2025-2',    'Globex seed: grant letter Igor', 'Seed data', now(), 'system:seed', 'seed'),
  ('bbbbbbbb-0000-4000-8000-000000000003', 'bbbb0000-0000-4000-8000-00000000000b', '88888888-8888-4888-8888-888888888888', '2025-07-01', '2025-07-01', 999,  'SO',    7,  0, 'signed',   'SO 2025-3',    'Globex seed: grant letter Zoé', 'Seed data', now(), 'system:seed', 'seed');
