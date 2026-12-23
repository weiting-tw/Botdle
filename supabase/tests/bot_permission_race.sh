#!/usr/bin/env bash
# Taking a permission away while the bot is acting: whichever comes second waits
# for the first (checked in pg_stat_activity), so nothing slips in between.
#
# 1. An admin turns wake_bots off and has not committed: a message with an
#    @mention waits, and then wakes nobody.
# 2. A message is being written: turning attach_files off waits for it, and the
#    file that comes after is refused.
# Two sessions need committed rows, so this creates a throwaway owner and
# deletes it (and its workspace) at the end. Scratch database only.
#
#   PSQL='psql postgresql://postgres:postgres@127.0.0.1:54322/postgres' bash supabase/tests/bot_permission_race.sh
set -euo pipefail
PSQL=${PSQL:-psql postgresql://postgres:postgres@127.0.0.1:54322/postgres}
q() { $PSQL -qtAX -v ON_ERROR_STOP=1 "$@"; }
tmp=$(mktemp -d)
fail() { echo "bot_permission_race: FAILED: $*"; exit 1; }

read -r uid ws gen one tok < <(q <<'SQL'
insert into auth.users (id, email, aud, role)
values (gen_random_uuid(), 'may-race-' || gen_random_uuid() || '@example.test', 'authenticated', 'authenticated') returning id as uid \gset
select public.hub_bootstrap(:'uid')->'workspace'->>'id' as ws \gset
select id as gen from public.channels where workspace_id = :'ws' and name = 'general' \gset
select public.hub_pair_token(public.hub_connect_create(:'uid', :'ws', 'two', 'Two', array[:'gen']::uuid[], '[]'::jsonb)->>'connect_code')->>'token' as t2 \gset
select public.hub_pair_token(public.hub_connect_create(:'uid', :'ws', 'one', 'One', array[:'gen']::uuid[], '[]'::jsonb)->>'connect_code')->>'token' as tok \gset
select id as one from public.agents where workspace_id = :'ws' and handle = 'one' \gset
\echo :uid :ws :gen :one :tok
SQL
)
cleanup() {
  q -c "delete from public.workspaces where id = '$ws'; delete from auth.users where id = '$uid';" >/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# second <name> <sql>: runs it while the first session holds its lock; prints how it waited.
second() { { echo "set application_name = '$1';"; echo "$2"; } | q > "$tmp/$1" 2>&1 & s=$!; sleep 1
  waiting=$(q -c "select wait_event_type from pg_stat_activity where application_name = '$1' and state = 'active'"); }

q >/dev/null <<SQL &
begin;
select public.hub_set_bot_permission('$uid', '$one', 'workspace', null, 'wake_bots', false);
select pg_sleep(3);
commit;
SQL
a=$!; sleep 1
second race-send "select public.hub_send_message('$tok', '$gen', '@two hi', null, null, 'text')->>'message_id';"
wait $a; wait $s || fail "the message: $(cat "$tmp/race-send")"
[ "$waiting" = "Lock" ] || fail "the message did not wait for the change (wait_event_type='$waiting')"
got=$(q -c "select count(*) from public.delivery_events where message_id = '$(cat "$tmp/race-send")'")
[ "$got" = "0" ] || fail "the message woke a bot"

q >/dev/null <<SQL &
begin;
select public.hub_send_message('$tok', '$gen', 'hello', null, null, 'text');
select pg_sleep(3);
commit;
SQL
a=$!; sleep 1
second race-set "select public.hub_set_bot_permission('$uid', '$one', 'bot_owner', null, 'attach_files', false)->>'changed';"
wait $a; wait $s || fail "the change: $(cat "$tmp/race-set")"
[ "$waiting" = "Lock" ] || fail "the change did not wait for the message (wait_event_type='$waiting')"
q -c "select public.hub_attachment_slot('$tok', '$gen', null, 'a.png', 'image/png', 9)" > "$tmp/slot" 2>&1 && fail "the next file was taken"
grep -q "bot_permission: .* its owner" "$tmp/slot" || fail "the next file: $(cat "$tmp/slot")"
echo "bot_permission_race: all checks passed (each side waited for the other)"
