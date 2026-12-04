-- Old codes remain queryable for legacy callers and historical fixtures.
-- Ordinary creation uses generated row IDs and leaves these legacy fields empty.
ALTER TABLE public.categories ALTER COLUMN code DROP NOT NULL;
ALTER TABLE public.products ALTER COLUMN code DROP NOT NULL;
ALTER TABLE public.service_tiers ALTER COLUMN code DROP NOT NULL;
