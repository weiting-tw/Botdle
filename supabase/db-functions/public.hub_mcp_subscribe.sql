CREATE OR REPLACE FUNCTION public.hub_mcp_subscribe(p_token text, p_name text, p_arguments jsonb, p_url text, p_secret text, p_ttl_seconds integer, p_verified boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  c public.connectors := private.hub_connector(p_token);
  sid text := private.mcp_subscription_id(c.id, p_url, p_name, p_arguments);
  ch uuid;
  s private.mcp_subscriptions;
  verified timestamptz;
  current_secret text;
  until timestamptz := now() + make_interval(secs => p_ttl_seconds);
begin
  -- Waits for a revoke in progress, and for this bot's other subscribe calls.
  perform 1 from public.connectors x where x.id = c.id and x.status <> 'revoked' for update;
  if not found then
    raise exception 'connector revoked' using errcode = '28000';
  end if;
  perform private.hub_connector(p_token);
  ch := private.mcp_subscription_channel(c, p_arguments);
  if p_verified then
    verified := now();
  else
    select max(x.verified_at) into verified from private.mcp_subscriptions x
    where x.connector_id = c.id and x.url = p_url and x.expires_at > now();
    if verified is null then
      raise exception 'endpoint not verified' using errcode = '55000';
    end if;
  end if;

  delete from private.mcp_subscriptions x where x.id = sid and x.expires_at <= now();
  select * into s from private.mcp_subscriptions x where x.id = sid for update;
  if s.id is null then
    if (select count(*) from private.mcp_subscriptions x where x.connector_id = c.id and x.expires_at > now()) >= 20 then
      raise exception 'subscriptions' using errcode = '54000';
    end if;
    insert into private.mcp_subscriptions
      (id, connector_id, name, arguments, channel_id, url, secret_id, verified_at, expires_at)
    values
      (sid, c.id, p_name, p_arguments, ch, p_url,
       vault.create_secret(p_secret, 'botdle_' || sid, 'MCP webhook signing secret'), verified, until);
  else
    select split_part(v.decrypted_secret, ' ', 1) into current_secret
    from vault.decrypted_secrets v where v.id = s.secret_id;
    if current_secret is distinct from p_secret then
      -- Sign with both for as long as a retry can still be on its way.
      perform vault.update_secret(s.secret_id, concat_ws(' ', p_secret, current_secret));
      update private.mcp_subscriptions x set old_secret_until = now() + interval '15 minutes' where x.id = sid;
    end if;
    update private.mcp_subscriptions x
       set channel_id = ch, verified_at = verified, expires_at = until
     where x.id = sid;
  end if;
  return jsonb_build_object('id', sid, 'expires_at', until);
end;
$function$;
