-- Lets the page ask before it starts: does this person have to confirm first that it is them
-- (private.confirm_first)? Then the code from the mail comes before the browser's own window, not
-- after it. This only answers. What refuses is the trigger, also when nobody asked.
--
-- Changes no data. Apply it before publishing the web page that calls it.
create function public.must_confirm(p_action text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.signed_in_now();
  return not exists (select 1 from private.confirm_first f where f.action = p_action and not f.enabled)
     and private.confirmed_lately((select auth.uid())) is not true;
end;
$$;
revoke all on function public.must_confirm(text) from public, anon, service_role;
grant execute on function public.must_confirm(text) to authenticated;
