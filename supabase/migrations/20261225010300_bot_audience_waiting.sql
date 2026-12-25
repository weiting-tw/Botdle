-- What waited for a bot from someone other than its owner when the bots began to
-- listen only to their owners (20261225010200, which adds the reason code; a new
-- code can't be used in the migration that adds it).
select private.bot_audience_end(a.id, 'hub')
  from public.agents a
 where a.audience = 'owner'
   and exists (select 1 from public.delivery_events d
                where d.workspace_id = a.workspace_id and d.agent_id = a.id and d.state = 'dispatched');
