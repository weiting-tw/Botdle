-- The `mcp` function checks a bot token (`bdl_…`) on every request, so a
-- revoked or unknown token gets 401 for initialize and tools/list too, not
-- only for tool calls. Raises 28000 like every hub_* function that takes a
-- connector token.

create function public.hub_bot_check(p_token text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform private.hub_connector(p_token);
end;
$$;
revoke all on function public.hub_bot_check(text) from public, anon, authenticated;
grant execute on function public.hub_bot_check(text) to service_role;
