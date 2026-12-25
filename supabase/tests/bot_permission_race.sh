#!/usr/bin/env bash
# Taking a permission away while the bot is acting: whichever comes second waits
# for the first (checked in pg_stat_activity), so nothing slips in between.
#
# 1. An admin turns wake_bots off and has not committed: a message with an
#    @mention waits, and then wakes nobody.
# 2. A message is being written: turning attach_files off waits for it, and the
#    file that comes after is refused.
# 3. An admin turns attach_files, then create_tasks off and has not committed: an
#    upload and a task wait, and are then refused. Here the lock in
#    private.bot_require counts, which 1 and 2 don't notice.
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
second() { { echo "set application_name = '$1';"; echo "$2"; } | q > "$tmp/$1" 2>&1 & s=$!; waiting=
  while [ "$waiting" != "Lock" ] && kill -0 $a 2>/dev/null; do # it may take a while to get there on a slow machine
    waiting=$(q -c "select wait_event_type from pg_stat_activity where application_name = '$1' and state = 'active'"); done; }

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

# refused <action> <words of the refusal> <sql of the bot>
refused() {
  q >/dev/null <<SQL &
begin;
select public.hub_set_bot_permission('$uid', '$one', 'workspace', null, '$1', false);
select pg_sleep(3);
commit;
SQL
  a=$!; sleep 1
  second "race-$1" "$3"
  wait $a; wait $s && fail "$1: taken, though it was turned off first"
  [ "$waiting" = "Lock" ] || fail "$1 did not wait for the change (wait_event_type='$waiting')"
  grep -q "bot_permission: this bot may not $2" "$tmp/race-$1" || fail "$1: $(cat "$tmp/race-$1")"
}
q -c "select public.hub_set_bot_permission('$uid', '$one', l, null, x, true) from unnest(array['bot_owner', 'workspace']) l, unnest(array['wake_bots', 'attach_files']) x" >/dev/null
refused attach_files "send files" "select public.hub_attachment_slot('$tok', '$gen', null, 'b.png', 'image/png', 9);"
refused create_tasks "give tasks" "select public.hub_send_task('$tok', '$gen', '@two do it', null, null, '[]', null);"
echo "bot_permission_race: all checks passed (each side waited for the other)"
