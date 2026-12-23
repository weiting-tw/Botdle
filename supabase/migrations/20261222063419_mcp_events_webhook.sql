-- MCP Events, webhook delivery (SEP-3415): an MCP bot's platform registers a
-- callback URL through the `mcp` function, and Botdle POSTs a signed event to
-- it when a message wakes that bot, so the bot need not wait for its next run.
--
--   messages_dispatch inserts a delivery_events row (all wake rules apply there)
--     -> trigger queues one row per matching subscription and calls the mcp
--        function (pg_net, sent after commit)
--     -> the function claims due rows (hub_mcp_webhook_claim checks again that
--        the bot may still get them), signs, POSTs, and reports each result.
--   pg_cron runs every minute for retries and clean-up.
--
-- Nothing here wakes a bot by itself, and delivery_events rows are only read:
-- get_new_messages and reply work the same with or without a subscription.
--
-- Signing secrets come from the client and are kept only in Vault. The call to
-- the function carries a key made here, also only in Vault. The function's
-- address is the api function's (Vault secret botdle_api_url, already set for
-- the attachment clean-up) with /api replaced by /mcp.

create table private.mcp_subscriptions (
  -- Derived from (connector, url, name, arguments); a routing handle, not a secret.
  id text primary key,
  connector_id uuid not null references public.connectors (id) on delete cascade,
  name text not null,
  arguments jsonb not null,
  -- From arguments.channel; null = every channel the bot is in.
  channel_id uuid references public.channels (id) on delete cascade,
  url text not null check (char_length(url) <= 2048),
  -- Vault secret: the signing secret, and after a rotation "<new> <old>".
  secret_id uuid not null,
  old_secret_until timestamptz,
  -- When the endpoint last proved it wants these deliveries.
  verified_at timestamptz not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index mcp_subscriptions_connector_idx on private.mcp_subscriptions (connector_id);
create index mcp_subscriptions_channel_idx on private.mcp_subscriptions (channel_id);

create table private.mcp_webhook_deliveries (
  id bigint generated always as identity primary key,
  subscription_id text not null references private.mcp_subscriptions (id) on delete cascade,
  event_id bigint not null references public.delivery_events (id) on delete cascade,
  -- webhook-id: random, one per message, the same on every retry.
  webhook_id text not null default 'msg_' || encode(extensions.gen_random_bytes(16), 'hex'),
  state text not null default 'pending' check (state in ('pending', 'delivered', 'abandoned')),
  attempt integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  -- A category (timeout, http_5xx, ...), never what the endpoint answered.
  last_error text,
  created_at timestamptz not null default now(),
  unique (subscription_id, event_id)
);
create index mcp_webhook_deliveries_due_idx on private.mcp_webhook_deliveries (next_attempt_at) where state = 'pending';
create index mcp_webhook_deliveries_event_idx on private.mcp_webhook_deliveries (event_id);

-- Verification requests sent, for rate limits.
create table private.mcp_webhook_challenges (
  connector_id uuid not null references public.connectors (id) on delete cascade,
  host text not null,
  created_at timestamptz not null default now()
);
create index mcp_webhook_challenges_connector_idx on private.mcp_webhook_challenges (connector_id);

revoke all on private.mcp_subscriptions, private.mcp_webhook_deliveries, private.mcp_webhook_challenges
  from public, anon, authenticated;
grant select, insert, update, delete
  on private.mcp_subscriptions, private.mcp_webhook_deliveries, private.mcp_webhook_challenges to service_role;

create function private.mcp_subscription_drop_secret()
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
revoke all on function private.mcp_subscription_drop_secret() from public, anon, authenticated;
create trigger mcp_subscriptions_drop_secret
  after delete on private.mcp_subscriptions
  for each row execute function private.mcp_subscription_drop_secret();

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'botdle_mcp_webhook_key',
                           'database -> mcp function: send due webhooks');

-- ---------------------------------------------------------------------------
-- Subscribe / unsubscribe (called by the mcp function with the bot's token)
-- ---------------------------------------------------------------------------
create function private.mcp_subscription_id(p_connector_id uuid, p_url text, p_name text, p_arguments jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  -- jsonb text is canonical: key order and spacing in the request don't matter.
  select 'sub_' || left(encode(extensions.digest(
    jsonb_build_array(p_connector_id, p_url, p_name, p_arguments)::text, 'sha256'), 'hex'), 32);
$$;

-- The channel a subscription is limited to (null = all). 42501 when the bot is
-- not in it; the same answer when there is no such channel.
create function private.mcp_subscription_channel(p_connector public.connectors, p_arguments jsonb)
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  ch uuid;
begin
  if p_arguments->>'channel' is null then
    return null;
  end if;
  select c.id into ch
  from public.channels c
  join public.channel_members cm on cm.channel_id = c.id and cm.kind = 'agent' and cm.agent_id = p_connector.agent_id
  where c.workspace_id = p_connector.workspace_id and c.name = p_arguments->>'channel';
  if ch is null then
    raise exception 'this bot is not in that channel' using errcode = '42501';
  end if;
  return ch;
end;
$$;

-- Before subscribing: may this bot, and does the endpoint need a verification
-- request first? Counts that request against the limits when it does.
create function public.hub_mcp_subscribe_check(p_token text, p_name text, p_arguments jsonb, p_url text, p_host text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
  sid text := private.mcp_subscription_id(c.id, p_url, p_name, p_arguments);
begin
  perform private.mcp_subscription_channel(c, p_arguments);
  if not exists (select 1 from private.mcp_subscriptions s where s.id = sid and s.expires_at > now())
     and (select count(*) from private.mcp_subscriptions s where s.connector_id = c.id and s.expires_at > now()) >= 20 then
    raise exception 'subscriptions' using errcode = '54000';
  end if;
  if exists (select 1 from private.mcp_subscriptions s
             where s.connector_id = c.id and s.url = p_url and s.expires_at > now()
               and s.verified_at > now() - interval '7 days') then
    return jsonb_build_object('id', sid, 'verified', true);
  end if;
  -- One at a time, so parallel calls can't pass the limits together.
  perform pg_advisory_xact_lock(hashtext('botdle_mcp_webhook_challenges'));
  if (select count(*) from private.mcp_webhook_challenges h
      where h.connector_id = c.id and h.created_at > now() - interval '10 minutes') >= 10
     or (select count(*) from private.mcp_webhook_challenges h
         where h.host = p_host and h.created_at > now() - interval '1 minute') >= 60 then
    raise exception 'verifications' using errcode = '54000';
  end if;
  insert into private.mcp_webhook_challenges (connector_id, host) values (c.id, p_host);
  return jsonb_build_object('id', sid, 'verified', false);
end;
$$;

-- Creates or refreshes. p_verified: the endpoint just answered a challenge;
-- otherwise an earlier verification of the same (bot, url) must still hold.
create function public.hub_mcp_subscribe(
  p_token text, p_name text, p_arguments jsonb, p_url text, p_secret text, p_ttl_seconds integer, p_verified boolean)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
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
$$;

create function public.hub_mcp_unsubscribe(p_token text, p_name text, p_arguments jsonb, p_url text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c public.connectors := private.hub_connector(p_token);
begin
  delete from private.mcp_subscriptions s
   where s.id = private.mcp_subscription_id(c.id, p_url, p_name, p_arguments) and s.connector_id = c.id
     and s.expires_at > now();
  return found;
end;
$$;

-- ---------------------------------------------------------------------------
-- Queue and send
-- ---------------------------------------------------------------------------
-- Asks the mcp function to send what is due. Never raises: a message must be
-- posted even when webhooks can't be; the next minute's run tries again.
create function private.mcp_webhook_kick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  api_url text;
  hook_key text;
begin
  select s.decrypted_secret into api_url from vault.decrypted_secrets s where s.name = 'botdle_api_url';
  select s.decrypted_secret into hook_key from vault.decrypted_secrets s where s.name = 'botdle_mcp_webhook_key';
  if api_url is null then
    raise warning 'MCP webhooks are not set up: add the Vault secret botdle_api_url';
    return;
  end if;
  perform net.http_post(
    url := regexp_replace(api_url, '/api/?$', '/mcp') || '/internal/webhooks/send',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || hook_key),
    timeout_milliseconds := 60000);
exception when others then
  raise warning 'MCP webhook call failed: %', sqlerrm;
end;
$$;

create function private.mcp_webhook_enqueue()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.mcp_webhook_deliveries (subscription_id, event_id)
  select s.id, new.id from private.mcp_subscriptions s
  where s.connector_id = new.connector_id and s.name = 'mention.created' and s.expires_at > now()
    and (s.channel_id is null or s.channel_id = new.channel_id);
  if found then
    perform private.mcp_webhook_kick();
  end if;
  return new;
exception when others then
  raise warning 'MCP webhook not queued for event %: %', new.id, sqlerrm;
  return new;
end;
$$;
create trigger delivery_events_mcp_webhook
  after insert on public.delivery_events
  for each row execute function private.mcp_webhook_enqueue();

create function private.mcp_webhook_check_key(p_key text)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not exists (select 1 from vault.decrypted_secrets s
                 where s.name = 'botdle_mcp_webhook_key' and s.decrypted_secret = p_key) then
    raise exception 'invalid key' using errcode = '28000';
  end if;
end;
$$;

-- Takes due deliveries for one attempt. Everything that could have changed
-- since the event was queued is checked here, right before the send: a row is
-- dropped when the subscription ended, the bot or its credential was revoked,
-- the bot was removed or left the channel, or the event is already closed.
-- Attempts: at once, then after 1, 2, 3 and 4 minutes (5 in all). The next
-- time is set before sending, so a function that dies midway is retried too.
create function public.hub_mcp_webhook_claim(p_key text, p_limit integer)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  items jsonb;
begin
  perform private.mcp_webhook_check_key(p_key);
  with due as (
    select d.id from private.mcp_webhook_deliveries d
    where d.state = 'pending' and d.next_attempt_at <= now()
    order by d.next_attempt_at
    limit least(greatest(p_limit, 1), 50)
    for update skip locked
  ), allowed as (
    select d.id
    from due
    join private.mcp_webhook_deliveries d on d.id = due.id
    join private.mcp_subscriptions s on s.id = d.subscription_id and s.expires_at > now()
    join public.connectors c on c.id = s.connector_id and c.status <> 'revoked'
    join public.agents a on a.id = c.agent_id and a.archived_at is null
    join public.delivery_events e on e.id = d.event_id and e.connector_id = c.id and e.workspace_id = c.workspace_id
      and e.state not in ('replied', 'failed', 'timeout')
      and (s.channel_id is null or s.channel_id = e.channel_id)
    join public.channel_members cm on cm.channel_id = e.channel_id and cm.kind = 'agent' and cm.agent_id = c.agent_id
    where d.attempt < 5
      and exists (select 1 from public.connector_credentials k
                  where k.connector_id = c.id and k.revoked_at is null and (k.expires_at is null or k.expires_at > now()))
  ), taken as (
    update private.mcp_webhook_deliveries d
       set state = case when al.id is null then 'abandoned' else 'pending' end,
           last_error = case when al.id is null and d.attempt < 5 then 'not_allowed' else d.last_error end,
           attempt = d.attempt + case when al.id is null then 0 else 1 end,
           next_attempt_at = now() + make_interval(mins => least(d.attempt + 1, 4))
      from due left join allowed al on al.id = due.id
     where d.id = due.id
    returning d.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'attempt', t.attempt, 'webhook_id', t.webhook_id,
           'subscription_id', s.id, 'url', s.url,
           'secrets', case when s.old_secret_until > now() then to_jsonb(string_to_array(v.decrypted_secret, ' '))
                           else jsonb_build_array(split_part(v.decrypted_secret, ' ', 1)) end,
           'name', s.name, 'timestamp', e.created_at,
           'data', jsonb_build_object(
             'event_id', e.id, 'message_id', m.id, 'channel', ch.name,
             'from', case when m.sender_kind = 'agent' then '@' || sa.handle
                          else private.hub_sender(m.workspace_id, m.sender_kind, m.sender_user_id, null, null)->>'display_name' end,
             'text', left(m.body, 280), 'truncated', char_length(m.body) > 280, 'hop', m.hop))), '[]'::jsonb)
    into items
  from taken t
  join private.mcp_subscriptions s on s.id = t.subscription_id
  join vault.decrypted_secrets v on v.id = s.secret_id
  join public.delivery_events e on e.id = t.event_id
  join public.messages m on m.id = e.message_id
  join public.channels ch on ch.id = e.channel_id
  left join public.agents sa on sa.id = m.sender_agent_id
  where t.state = 'pending';
  return items;
end;
$$;

-- p_error: null = accepted; p_retry false = the endpoint refused it for good.
create function public.hub_mcp_webhook_result(p_key text, p_id bigint, p_attempt integer, p_error text, p_retry boolean)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform private.mcp_webhook_check_key(p_key);
  update private.mcp_webhook_deliveries d
     set state = case when p_error is null then 'delivered'
                      when p_retry and d.attempt < 5 then 'pending'
                      else 'abandoned' end,
         last_error = p_error
   where d.id = p_id and d.attempt = p_attempt and d.state = 'pending';
end;
$$;

-- Every minute: send what is due again, and clean up.
create function private.mcp_webhook_tick()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.mcp_subscriptions s using public.connectors c
   where c.id = s.connector_id and (s.expires_at < now() or c.status = 'revoked');
  delete from private.mcp_webhook_deliveries d
   where d.state <> 'pending' and d.created_at < now() - interval '1 day';
  delete from private.mcp_webhook_challenges h where h.created_at < now() - interval '1 hour';
  if exists (select 1 from private.mcp_webhook_deliveries d where d.state = 'pending' and d.next_attempt_at <= now()) then
    perform private.mcp_webhook_kick();
  end if;
end;
$$;

revoke all on function
  private.mcp_subscription_id(uuid, text, text, jsonb), private.mcp_subscription_channel(public.connectors, jsonb),
  private.mcp_webhook_kick(), private.mcp_webhook_enqueue(), private.mcp_webhook_check_key(text), private.mcp_webhook_tick(),
  public.hub_mcp_subscribe_check(text, text, jsonb, text, text),
  public.hub_mcp_subscribe(text, text, jsonb, text, text, integer, boolean),
  public.hub_mcp_unsubscribe(text, text, jsonb, text),
  public.hub_mcp_webhook_claim(text, integer),
  public.hub_mcp_webhook_result(text, bigint, integer, text, boolean)
from public, anon, authenticated;
grant execute on function
  private.mcp_subscription_id(uuid, text, text, jsonb), private.mcp_subscription_channel(public.connectors, jsonb),
  private.mcp_webhook_check_key(text),
  public.hub_mcp_subscribe_check(text, text, jsonb, text, text),
  public.hub_mcp_subscribe(text, text, jsonb, text, text, integer, boolean),
  public.hub_mcp_unsubscribe(text, text, jsonb, text),
  public.hub_mcp_webhook_claim(text, integer),
  public.hub_mcp_webhook_result(text, bigint, integer, text, boolean)
to service_role;

select cron.schedule('botdle-mcp-webhooks', '* * * * *', $$select private.mcp_webhook_tick()$$);
