-- Local development seed: the fictitious company "Acme SAS". Never real data.
-- Runs on `supabase db reset` (local only). Logins: password "acme-dev-only" for every user,
-- for local testing; magic links also work through the local mail catcher.

-- People (auth users + profiles)
INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data, confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current, phone_change, phone_change_token, reauthentication_token)
VALUES
  ('00000000-0000-0000-0000-000000000000', '11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated', 'alice@acme.test', crypt('acme-dev-only', gen_salt('bf')), now(), now(), now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Alice Martin"}', '', '', '', '', '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated', 'bruno@acme.test', crypt('acme-dev-only', gen_salt('bf')), now(), now(), now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Bruno Petit"}', '', '', '', '', '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '33333333-3333-4333-8333-333333333333', 'authenticated', 'authenticated', 'chloe@acme.test', crypt('acme-dev-only', gen_salt('bf')), now(), now(), now(), '{"provider":"email","providers":["email"]}', '{"full_name":"Chloé Durand"}', '', '', '', '', '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '44444444-4444-4444-8444-444444444444', 'authenticated', 'authenticated', 'david@acme.test', crypt('acme-dev-only', gen_salt('bf')), now(), now(), now(), '{"provider":"email","providers":["email"]}', '{"full_name":"David Leroy"}', '', '', '', '', '', '', '', '');

INSERT INTO auth.identities (id, user_id, provider_id, identity_data, provider, created_at, updated_at, last_sign_in_at)
SELECT gen_random_uuid(), u.id, u.id::text, jsonb_build_object('sub', u.id::text, 'email', u.email), 'email', now(), now(), now()
FROM auth.users u WHERE u.email LIKE '%@acme.test';

INSERT INTO public.profiles (id, email, full_name, role, updated_by, changed_via, change_reason) VALUES
  ('11111111-1111-4111-8111-111111111111', 'alice@acme.test', 'Alice Martin', 'admin', 'system:seed', 'seed', 'Seed data'),
  ('22222222-2222-4222-8222-222222222222', 'bruno@acme.test', 'Bruno Petit', 'user', 'system:seed', 'seed', 'Seed data'),
  ('33333333-3333-4333-8333-333333333333', 'chloe@acme.test', 'Chloé Durand', 'user', 'system:seed', 'seed', 'Seed data'),
  ('44444444-4444-4444-8444-444444444444', 'david@acme.test', 'David Leroy', 'user', 'system:seed', 'seed', 'Seed data');

-- Company facts (round figures, obviously fictitious)
INSERT INTO public.company_facts (key, value, effective_date, source_document, note, created_by) VALUES
  ('share_price', '100', '2025-06-01', 'Acme seed: PV AGE 2025-06-01', 'Seed round price', 'system:seed'),
  ('fmv_per_share', '40', '2025-07-01', 'Acme seed: valuation report 2025-07-01', 'Fair market value', 'system:seed'),
  ('valuation', '20000000', '2025-06-01', 'Acme seed: PV AGE 2025-06-01', 'Post-money', 'system:seed'),
  ('fully_diluted_shares', '200000', '2025-06-01', 'Acme seed: cap table 2025-06-01', 'Fully diluted', 'system:seed'),
  ('esop_pool_shares', '20000', '2025-06-01', 'Acme seed: plan BSPCE 2025', 'Pool', 'system:seed'),
  ('default_vesting', '{"cliffMonths":12,"totalMonths":48,"yearlyPercentages":[25,25,25,25]}', '2025-01-01', 'Acme seed: plan BSPCE 2025', 'Linear 4 years', 'system:seed'),
  ('strike_tiers', '[{"beforeDate":"2025-07-01","strikePrice":10,"roundName":"Pre-seed"},{"beforeDate":null,"strikePrice":40,"roundName":"Seed"}]', '2025-07-01', 'Acme seed: board minutes 2025-07-01', 'Strike tiers', 'system:seed'),
  ('funding_rounds', '[{"name":"Pre-seed","date":"2024-03","sharePrice":25,"valuation":4000000,"description":""},{"name":"Seed","date":"2025-06","sharePrice":100,"valuation":20000000,"description":""}]', '2025-06-01', 'Acme seed: PV AGE 2025-06-01', 'Rounds', 'system:seed'),
  ('projection_scenarios', '[{"label":"Acme Today","valuation":20,"dilutionFromCurrent":0,"company":"","companyLogo":"","companyNote":"","emoji":"","color":"from-emerald-500 to-emerald-700"},{"label":"Series A","valuation":80,"dilutionFromCurrent":0.2,"company":"","companyLogo":"","companyNote":"","emoji":"","color":"from-sky-500 to-sky-700"}]', '2025-06-01', 'Acme seed: illustrative', 'Scenarios', 'system:seed');

-- Grants
INSERT INTO public.allocations (id, user_id, grant_date, vesting_start_date, shares, equity_type, strike_price, subscription_price, status, grant_reference, source_document, change_reason, verified_at, updated_by, changed_via) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', '2025-03-01', '2025-03-01', 1200, 'BSPCE', 10, 0, 'signed', 'BSPCE 2025-1', 'Acme seed: grant letter Bruno', 'Seed data', now(), 'system:seed', 'seed'),
  ('aaaaaaaa-0000-4000-8000-000000000002', '33333333-3333-4333-8333-333333333333', '2025-09-15', '2025-09-15', 800, 'BSPCE', 40, 0, 'signed', 'BSPCE 2025-2', 'Acme seed: grant letter Chloé', 'Seed data', now(), 'system:seed', 'seed'),
  ('aaaaaaaa-0000-4000-8000-000000000003', '44444444-4444-4444-8444-444444444444', '2025-10-01', '2025-10-01', 300, 'BSA', 40, 1, 'promised', 'BSA 2025-1', 'Acme seed: advisor agreement David', 'Seed data', null, 'system:seed', 'seed');
