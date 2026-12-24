-- hub_poll writes down how long ago the bot polled before. now() is when the
-- transaction began: of two polls at the same time, one can wait for the other's
-- lock on the connector and then find a last_poll_at after its own now(). The
-- negative gap broke connectors_observed_poll_interval_seconds_check and that
-- poll failed. Such a gap is 0. connector_sync runs hub_poll, so this is for both.
-- Changes the function as it is now, so that nothing added to it since is lost.
do $$
declare
  def text := pg_get_functiondef('public.hub_poll(text, bigint, integer, boolean)'::regprocedure);
  was constant text := 'least(extract(epoch from now() - last_poll_at)::integer, 86400)';
begin
  if length(def) - length(replace(def, was, '')) <> length(was) then
    raise exception 'hub_poll: expected once: %', was;
  end if;
  execute replace(def, was, 'greatest(0, ' || was || ')');
end;
$$;
