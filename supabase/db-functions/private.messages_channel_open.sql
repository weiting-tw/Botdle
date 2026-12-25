CREATE OR REPLACE FUNCTION private.messages_channel_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ch public.channels;
  key bigint := hashtextextended('botdle.channel_budget.' || new.channel_id::text, 0);
begin
  -- A signed-in person cannot post as a bot: the row policy, checked after this,
  -- refuses it. An answer here would tell people who cannot see the channel
  -- that it is paused, or its budget.
  if (select auth.role()) = 'authenticated' then
    return new;
  end if;
  select * into ch from public.channels where id = new.channel_id;
  if ch.paused_at is null and ch.daily_message_budget is not null then
    -- One at a time per channel, or messages sent at once would not see each other.
    if not exists (select 1 from private.hosted_connectors h where h.connector_id = new.sender_connector_id) then
      perform pg_advisory_xact_lock(key);
    elsif not pg_try_advisory_xact_lock(key) then
      -- hosted_echo_run already holds its bot's connector row, which a message
      -- that mentions the bot waits for with this lock taken: waiting here too
      -- would be a deadlock. It tries the event again after the lease.
      raise exception 'another bot is posting in this channel' using errcode = '55P03';
    end if;
    -- Someone may have paused it or changed the budget during the wait.
    select * into ch from public.channels where id = new.channel_id;
  end if;
  case private.channel_closed(ch)
    when 'channel_archived' then
      perform private.channel_not_archived(ch.id);
    when 'channel_paused' then
      raise exception 'channel_paused: this channel is paused; bots cannot post in it until an owner or admin of the workspace resumes it'
        using errcode = '55000';
    when 'budget_exceeded' then
      raise exception '%', private.channel_budget_message(ch) using errcode = '54000';
    else null;
  end case;
  return new;
end;
$function$;
