-- When a hosted connector row goes away (its connector or workspace was
-- deleted), delete its token from Vault too.
create function private.hosted_connector_drop_secret()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from vault.secrets where id = old.secret_id;
  return old;
end;
$$;
revoke all on function private.hosted_connector_drop_secret() from public, anon, authenticated;

create trigger hosted_connectors_drop_secret
  after delete on private.hosted_connectors
  for each row execute function private.hosted_connector_drop_secret();
