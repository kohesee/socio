-- ============================================================================
-- 14 · Self-registration
--
-- Until now a researcher account could only be created by a script with the
-- service role key. That is fine for a seeded demo and useless for anyone who
-- wants to actually sign up, so this adds the missing half.
--
-- The obvious implementation — let the browser insert its own row into
-- researcher_master after signing up — is the wrong one, twice over:
--
--   · It needs an INSERT policy on researcher_master granted to authenticated
--     users. That same policy lets any signed-in account manufacture extra
--     researcher rows, including ones claiming another institution, which is
--     exactly the grant researcher_master exists to control. RLS on the rest of
--     the schema keys off is_researcher() and current_researcher_institution(),
--     so a forged row here escalates everywhere.
--
--   · It is two round trips with no transaction between them. A browser that
--     closes after signUp but before the insert leaves an auth user with no
--     researcher row — able to sign in, unable to do anything, and invisible to
--     every query that looks for researchers.
--
-- A trigger on auth.users closes both. The row is created in the same
-- transaction as the account, and the client is never granted INSERT at all.
-- ============================================================================

create or replace function public.handle_new_researcher()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  meta_name        text;
  meta_institution text;
  meta_area        text;
  existing         public.researcher_master%rowtype;
begin
  -- raw_user_meta_data is supplied by the client in signUp(options.data) and is
  -- therefore attacker-controlled. Only the three descriptive fields are read
  -- from it, and each is trimmed and length-capped.
  --
  -- Note what is NOT read: role and is_active are set below as literals. A
  -- signup that posts {"role": "admin"} gets a researcher like everyone else.
  -- Reading a privilege field from user-supplied metadata is the standard way
  -- this pattern is got wrong.
  meta_name        := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'name', '')), '');
  meta_institution := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'institution', '')), '');
  meta_area        := nullif(btrim(coalesce(new.raw_user_meta_data ->> 'research_area', '')), '');

  -- A researcher row may already exist for this address. researcher_master
  -- carries a nullable auth_user_id precisely so a team can be seeded before
  -- anyone has signed in, which is how the bundled dataset ships, so the first
  -- question is whether this signup is claiming one of those rows rather than
  -- creating a new one.
  --
  -- Getting this wrong is not subtle: an unconditional insert hits
  -- researcher_email_unique, the exception propagates out of the trigger, and
  -- the whole signup transaction is rolled back — the account cannot be created
  -- at all. That is what happened the first time this shipped, and it took out
  -- the seeded setup script with it.
  select * into existing
  from public.researcher_master
  where lower(email) = lower(new.email)
  limit 1;

  if found then
    -- Already claimed by a different account: leave it alone. Re-pointing an
    -- existing researcher's row at a new auth user would hand over their
    -- validation history, and the unique index on auth_user_id would reject it
    -- anyway.
    if existing.auth_user_id is not null then
      return new;
    end if;

    -- Link the seeded row, filling only the fields it is missing. Metadata does
    -- not overwrite a curated name or institution: the seeded value was set
    -- deliberately and the signup form's is whatever the visitor typed.
    update public.researcher_master
    set auth_user_id  = new.id,
        name          = coalesce(nullif(btrim(name), ''), meta_name, split_part(new.email, '@', 1)),
        institution   = coalesce(nullif(btrim(institution), ''), meta_institution, 'Unaffiliated'),
        research_area = coalesce(research_area, meta_area)
    where researcher_id = existing.researcher_id;

    return new;
  end if;

  -- No existing row: a genuine new registration.
  --
  -- The name and institution fallbacks keep the trigger total. An account
  -- created by any other route — the Supabase dashboard, a CLI invite, a seed
  -- script — carries no metadata, and a NOT NULL violation here would abort
  -- that account's creation entirely.
  insert into public.researcher_master (
    auth_user_id, name, institution, research_area, email, role, is_active
  )
  values (
    new.id,
    left(coalesce(meta_name, split_part(new.email, '@', 1)), 120),
    left(coalesce(meta_institution, 'Unaffiliated'), 160),
    left(meta_area, 200),
    new.email,
    'researcher',
    true
  )
  on conflict (auth_user_id) do nothing;

  return new;
end;
$$;

comment on function public.handle_new_researcher is
  'Links or creates the researcher_master row for a new auth user, in the same transaction. Claims a pre-seeded row when one matches the address; never re-points a row already owned by another account. Role and active status are literals here, never read from client-supplied metadata.';

-- Recreated rather than guarded, so re-running the migration is safe.
drop trigger if exists on_auth_user_created on auth.users;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_researcher();

-- ----------------------------------------------------------------------------
-- Registering an email is not a licence to read the corpus
--
-- researcher_master_read already restricts rows to the caller's own record and
-- their institution's, so a new account sees itself and its colleagues. Every
-- other table stays behind is_researcher(), which this trigger satisfies.
--
-- That is a deliberate position and worth stating: this platform treats a
-- signup as sufficient for read access to analytical output, and records every
-- consequential action in research_audit_log instead of gating entry. An
-- operator who wants approval-before-access should set is_active to false in
-- the insert above and approve accounts by hand — the policies already honour
-- it, because is_researcher() tests is_active.
--
-- One limitation, stated rather than left to be discovered. `institution` is
-- free text that the registrant asserts about themselves, and
-- researcher_master_read lets a researcher see every row sharing their
-- institution. So anyone who registers claiming an institution can read that
-- institution's researcher list — names, addresses, research areas. Nothing
-- else opens up: the analytical tables key off is_researcher(), which any
-- account satisfies anyway, and role is not settable here.
--
-- That is the accepted cost of self-serve signup. Closing it properly means
-- verifying affiliation, by matching the email domain against a list of
-- approved ones or by an invitation flow, and neither is worth pretending to
-- have done in a comment while the free-text field stays.
-- ----------------------------------------------------------------------------
