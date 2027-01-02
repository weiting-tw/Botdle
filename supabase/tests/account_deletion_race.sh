#!/usr/bin/env bash
# Deleting an account while something else happens:
#
#   before  a change is open when the deletion starts: the deletion waits for it, and then takes it
#           away too, or answers account_busy and does so when it is run again
#   midway  the same, but the change has only taken its first lock when the deletion starts
#   after   the deletion is open when the change starts: the change waits, and is then refused
#   two     two people who are in each other's workspaces are deleted at once
#   cancel  waits for a deletion that is open, and what the person does waits for the cancel; when Auth
#           is deleting the account right now, it waits for that and answers account_gone
#   trial   someone with the same address, written differently, asks for a trial while the
#           deletion of the one who had it is open: trial_used
#   🔒      the roster of a channel changes, or somebody opens one: whichever is first, the deletion goes by
#           what is there when it has its turn, and leaves nobody without someone who manages the channel
#
# Every time the account can then be deleted, and no workspace, membership, working code or token
# of the person is left. A deadlock (40P01) or a wait without end is a failure.
#
# Each step goes on when one session is seen waiting for the other (pg_stat_activity). This needs
# committed rows: throwaway people and workspaces, deleted at the end. Scratch database only.
#
#   PSQL='docker exec -i supabase_db_botdle psql -U postgres -d postgres' bash supabase/tests/account_deletion_race.sh
set -euo pipefail
PSQL=${PSQL:-psql postgresql://postgres:postgres@127.0.0.1:54322/postgres}
mail="deletion-race-$$-$(date +%s)"
app="deletion-race-$$"
tmp=$(mktemp -d)
step=setup
passed=0
gone= # the accounts that were deleted
trial_key= # the one that was there before
fail() { echo "account_deletion_race: FAILED: $step: $*"; exit 1; }

procs=()
cleanup() {
  local status=$? IFS=$' \t\n' # as it was: a stop can come in the middle of a read
  trap - EXIT; trap '' INT TERM
  # First the sessions: this also lets go of a transaction that is still open.
  $PSQL -qtAX -v ON_ERROR_STOP=1 >"$tmp/cleanup" 2>&1 <<SQL || { cat "$tmp/cleanup"; status=1; }
set lock_timeout = '10s';
select pg_terminate_backend(pid, 5000) from pg_stat_activity where application_name = '$app';
create temp table people as select id from auth.users where email like '$mail-%';
delete from public.workspaces where owner_id in (select id from people);
delete from auth.users where id in (select id from people);
delete from public.pairing_codes where connector_version = '$app';
delete from private.invite_redemptions where code_id in (select id from private.invite_codes where label = '$app');
delete from private.invite_codes where label = '$app';
delete from vault.secrets where name = 'botdle_trial_email_key' and id::text <> '$trial_key';
delete from private.account_deletions where user_id in (select id from people)
   or user_id::text in (select unnest(string_to_array('$gone', ' ')));
SQL
  kill "${procs[@]}" 2>/dev/null || true
  rm -rf "$tmp"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Three sessions, each one psql that is written to and read from: M looks, A and B are the two that meet.
# A session is the number of the file its answers come from; what is written to it goes to the next one.
M=3 A=5 B=7
mkfifo "$tmp"/{m,a,b}.{in,out}
exec 3<>"$tmp/m.out" 4<>"$tmp/m.in" 5<>"$tmp/a.out" 6<>"$tmp/a.in" 7<>"$tmp/b.out" 8<>"$tmp/b.in"
for s in m a b; do $PSQL -qtAX <"$tmp/$s.in" >"$tmp/$s.out" 2>"$tmp/$s.err" & procs+=($!); done

# send <session> <sql>: starts it. answer <session>: waits for its end; $got is what it said, or "ERROR <code> <message>".
send() { printf '%s\n;\n\\if :ERROR\n\\echo ERROR :SQLSTATE :LAST_ERROR_MESSAGE\n\\endif\n\\echo ~done~\n' "$2" >&$(($1 + 1)); }
answer() {
  local line; got=
  while IFS= read -r -t 30 line <&"$1" || fail "no answer from the database: $(cat "$tmp"/*.err)"; do
    [ "$line" != "~done~" ] || return 0
    got+="${got:+ }$line"
  done
}
ask() { send "$1" "$2"; answer "$1"; }
must() { ask "$1" "$2"; [[ "$got" != *ERROR* ]] || fail "$got ($2)"; }
want() { [[ "$got" =~ $2 ]] || fail "$1: want $2, got: $got"; }

pids=()
for s in $M $A $B; do
  must $s "set application_name = '$app'"
  must $s "set statement_timeout = '20s'"
  must $s "set lock_timeout = '15s'"
  must $s "select pg_backend_pid()"; pids[$s]=$got
done
for s in $A $B; do must $s "set role service_role"; done
must $M "select id from vault.secrets where name = 'botdle_trial_email_key'"; trial_key=$got

# waits <session> <for session>: until it waits for a lock the other holds. It is over before that: a failure.
waits() {
  while :; do
    must $M "select count(*) from pg_stat_activity where pid = ${pids[$1]} and wait_event_type = 'Lock' and ${pids[$2]} = any (pg_blocking_pids(pid))"
    [ "$got" != 1 ] || return 0
    if read -t 0 <&"$1"; then answer "$1"; fail "did not wait for the other session, but answered: $got"; fi
  done
}

# Three people, new for every step. P owns WP and is an admin of WO. O owns WO and is an admin of WP.
# N is in no workspace and has a link to each.
# Codes: P's for WO and WP, O's for WP, and one that nobody has approved yet.
people() {
  must $M "select string_agg(gen_random_uuid()::text, ' ') from generate_series(1, 3)"; read -r P O N <<<"$got"
  must $M "insert into auth.users (id, email, aud, role, email_confirmed_at)
    select u, '$mail-' || u, 'authenticated', 'authenticated', now() from unnest('{$P,$O,$N}'::uuid[]) u"
  must $M "select concat_ws(' ', public.hub_own_workspace('$P')->'workspace'->>'id', public.hub_own_workspace('$O')->'workspace'->>'id')"
  read -r WP WO <<<"$got"
  must $M "insert into public.workspace_members (workspace_id, user_id, role) values ('$WO', '$P', 'admin'), ('$WP', '$O', 'admin')"
  must $M "select string_agg(c.id::text, ' ' order by c.workspace_id = '$WP') from public.channels c
    where c.workspace_id in ('$WO', '$WP') and c.name = 'general'"; read -r GO GP <<<"$got"
  must $M "select concat_ws(' ',
    public.hub_connect_create('$P', '$WO', 'bot-p', 'Bot P', '{$GO}', '[]')->>'connect_code',
    public.hub_connect_create('$P', '$WP', 'bot-p', 'Bot P', '{$GP}', '[]')->>'connect_code',
    public.hub_connect_create('$O', '$WP', 'bot-o', 'Bot O', '{$GP}', '[]')->>'connect_code',
    public.hub_workspace_invite_create('$O', '$WO', 'member', '{$GO}', 1, 1)->>'token',
    public.hub_workspace_invite_create('$P', '$WP', 'member', '{$GP}', 1, 1)->>'token')"
  read -r code_wo code_wp code_o link_wo link_wp <<<"$got"
  must $M "select concat_ws(' ', x->>'device_code', x->>'user_code') from public.hub_pair_start('new', 'polling', '[]', '$app') x"
  read -r code_new user_code <<<"$got"
  codes="$code_wo $code_wp $code_new" tokens=
}

# asked <code> <channel> <handle> <person>: the bot is connected and the person has asked it something. $token, $event.
asked() {
  must $M "select public.hub_pair_token('$1')->>'token'"; token=$got; tokens+=" $token"
  must $M "select (private.hub_connector('$token')).id" # used just now, so the answer begins with the event
  must $M "insert into public.messages (workspace_id, channel_id, sender_kind, sender_user_id, body)
    select workspace_id, id, 'human', '$4', '@$3 hello' from public.channels where id = '$2'"
  must $M "select id from public.delivery_events where channel_id = '$2' and state = 'dispatched'"; event=$got
  [ -n "$event" ] || fail "the bot was not asked"
}

# change <what>: $first is a lock it begins with, $sql the change, $ok its answer, and $refused the one after the deletion.
change() {
  first="select 1 from public.workspaces where id = '$WO' for share" as="select 1"
  case "$1" in
    accept) sql="select public.hub_workspace_invite_accept('$N', '$link_wo')" ok='"status": "ok"' refused='ERROR 42501 account_deleting' ;;
    own) sql="select public.hub_own_workspace('$N')" ok='"workspace"' refused='ERROR 42501 account_deleting' ;;
    insert) # as a page does it
      as="select set_config('role', 'authenticated', true), set_config('request.jwt.claims', '{\"sub\": \"$N\", \"role\": \"authenticated\"}', true)"
      sql="insert into public.workspaces (name, owner_id) values ('Race', '$N')" ok='^$' refused='ERROR 42501 account_deleting' ;;
    approve) sql="select public.hub_pair_approve('$P', '$user_code', '$WO', 'bot-new', 'New', '{$GO}')" ok='"agent"' refused='ERROR 42501 workspace owner or admin' ;;
    approve_own) first="select 1 from public.workspaces where id = '$WP' for share"
      sql="select public.hub_pair_approve('$P', '$user_code', '$WP', 'bot-new', 'New', '{$GP}')" ok='"agent"' refused='ERROR 42501 workspace owner or admin' ;;
    exchange) first="select 1 from public.pairing_codes where device_code_hash = private.hub_sha256('$code_wo') for no key update"
      sql="select public.hub_pair_token('$code_wo')" ok='"token"' refused='"status": "cancelled"' ;;
    exchange_own) first="select 1 from public.pairing_codes where device_code_hash = private.hub_sha256('$code_wp') for no key update"
      sql="select public.hub_pair_token('$code_wp')" ok='"token"' refused='ERROR P0002' ;;
    rename) first="select 1 from public.workspaces where id = '$WO' for no key update"
      sql="select public.hub_set_member_name('$P', '$WO', 'Race Name')" ok='Race Name' refused='ERROR 42501 you are not in this workspace' ;;
    # Someone else, in a workspace that goes.
    exchange_other) first="select 1 from public.pairing_codes where device_code_hash = private.hub_sha256('$code_o') for no key update"
      sql="select public.hub_pair_token('$code_o')" ok='"token"' refused='ERROR P0002' ;;
    accept_other) first="select 1 from public.workspaces where id = '$WP' for share"
      sql="select public.hub_workspace_invite_accept('$N', '$link_wp')" ok='"status": "ok"' refused='"status": "invalid"' ;;
    # A bot answers: P's in O's workspace, and O's in the one that goes.
    reply) asked "$code_wo" "$GO" bot-p "$P" ;;
    reply_other) asked "$code_o" "$GP" bot-o "$O" ;;
    # The same bots, but a call begins with noting that the token was used, which it does once a minute.
    call | poll) asked "$code_wo" "$GO" bot-p "$P" ;;
    call_other | poll_other) asked "$code_o" "$GP" bot-o "$O" ;;
  esac
  case "$1" in call* | poll*)
      must $M "update public.connector_credentials set last_used_at = null where token_hash = private.hub_sha256('$token')"
      first="select (private.hub_connector('$token')).id" sql="select public.hub_send_message('$token', null, 'Answer', null, $event, 'text')" ok='"message_id"' ;; esac
  case "$1" in poll*) sql="select public.hub_poll('$token', 0, 5, true)" ok='"events"' ;; esac
  case "$1" in reply*) first="select 1 from public.delivery_events where id = $event for update"
      sql="select public.hub_send_message('$token', null, 'Answer', null, $event, 'text')" ok='"message_id"' refused='ERROR' ;; esac
  # Its token was read before the deletion ended: that one answer may still arrive, and nothing after it.
  [ "$1" != reply ] || refused='"message_id"|ERROR'
  case "$1" in accept | own | insert) who=$N codes= ;; *) who=$P ;; esac
}
changed() { # its answer, and the token in it
  want "the change" "$ok"
  if [[ "$got" =~ bdl_[A-Za-z0-9_-]+ ]]; then tokens+=" ${BASH_REMATCH[0]}"; fi
}

# deletion <person>: $delete, naming every workspace the person owns now.
deletion() {
  must $M "select coalesce(array_agg(id), '{}') from public.workspaces where owner_id = '$1'"
  delete="select public.hub_delete_account('$1', '{}', '$got')"
}
# finish <person>: $got is what the deletion answered. Again if it was busy, then the account, then what is left.
finish() {
  if [[ "$got" == "ERROR 55000 account_busy"* ]]; then deletion "$1"; ask $B "$delete"; fi
  want "the deletion" '^\{.*"deleted_workspaces"'
  gone+=" $1"
  ask $M "delete from auth.users where id = '$1'"; want "deleting the account" '^$'
  ask $B "select public.hub_delete_account_done('$1')"; want "closing the deletion" '"state": "done"'
  must $M "select (select count(*) from public.workspaces where owner_id = '$1') || ' ' ||
                  (select count(*) from public.workspace_members where user_id = '$1') +
                  (select count(*) from public.channel_members where user_id = '$1') || ' ' ||
                  (select count(*) from public.audit_log where detail::text like '%Race Name%')"
  want "workspaces, memberships and names left" '^0 0 0$'
}
nothing_works() {
  local x
  for x in $tokens; do ask $M "select (private.hub_connector('$x')).id"; want "a token of the person" 'ERROR 28000'; done
  for x in $codes; do ask $M "select public.hub_pair_token('$x')"; [[ "$got" != *bdl_* ]] || fail "a code of the person still connects: $got"; done
}
passes() { passed=$((passed + 1)); echo "PASS $step"; }

before() {
  step="$1, before the deletion"; people; change "$1"
  must $A "begin"; must $A "$as"; ask $A "$sql"; changed
  deletion "$who"; send $B "$delete"; waits $B $A
  must $A "commit"
  answer $B; finish "$who"; nothing_works; passes
}
midway() {
  step="$1, midway when the deletion starts"; people; change "$1"
  must $A "begin"; must $A "$first"
  deletion "$who"; send $B "$delete"; waits $B $A
  ask $A "$sql"; changed
  must $A "commit"
  answer $B; finish "$who"; nothing_works; passes
}
after() {
  step="$1, after the deletion began: the change waits, and is then refused"
  [ "$1" != reply ] || step="reply, after the deletion began: the change waits"
  people; change "$1"
  deletion "$who"; must $B "begin"; must $B "$delete"; local deleted=$got
  must $A "begin"; must $A "$as"; send $A "$sql"; waits $A $B
  must $B "commit"
  answer $A; want "the change" "$refused"
  must $A "commit"
  got=$deleted; finish "$who"; nothing_works; passes
}
two() { # <first> <second>
  step="two deletions, $1 first"; people
  deletion "${!1}"; must $A "begin"; must $A "$delete"; local deleted=$got
  deletion "${!2}"; send $B "$delete"; waits $B $A
  must $A "commit"
  answer $B; finish "${!2}"
  got=$deleted; finish "${!1}"
  codes+=" $code_o"; nothing_works; passes
}

cancel_after_deletion() {
  step="cancel, while the deletion is open: waits, and then cancels it"; people; local cancel="select public.hub_delete_account_cancel('$N')"
  deletion "$N"; must $B "begin"; must $B "$delete"
  send $A "$cancel"; waits $A $B
  must $B "commit"
  answer $A; want "the cancel" '"state": "cancelled"'
  passes
}
change_after_cancel() {
  step="a change, while the cancel is open: waits, and then goes through"; people; change accept; local cancel="select public.hub_delete_account_cancel('$N')"
  deletion "$N"; must $B "$delete"
  must $B "begin"; must $B "$cancel"
  send $A "$sql"; waits $A $B
  must $B "commit"
  answer $A; changed; passes
}
cancel_after_auth() {
  step="cancel, while Auth deletes the account: waits, and answers account_gone"; people; local cancel="select public.hub_delete_account_cancel('$N')"
  deletion "$N"; must $B "$delete"; local deleted=$got
  must $B "reset role"; must $B "begin"; must $B "delete from auth.users where id = '$N'"
  send $A "$cancel"; waits $A $B
  must $B "commit"; must $B "set role service_role"
  answer $A; want "the cancel" 'ERROR 55000 account_gone'
  got=$deleted; finish "$N"; passes
}

trial() {
  step="a trial for the same address, after the deletion began"; codes= tokens=
  local one two
  must $M "select string_agg(gen_random_uuid()::text, ' ') from generate_series(1, 2)"; read -r one two <<<"$got"
  must $M "insert into auth.users (id, email, aud, role, email_confirmed_at)
    values ('$one', '$mail-a.b@gmail.com', 'authenticated', 'authenticated', now()), ('$two', '$mail-ab@gmail.com', 'authenticated', 'authenticated', now())"
  must $M "insert into private.invite_codes (code_hash, code_prefix, kind, label, max_uses, expires_at)
    values (private.hub_sha256(private.hub_norm_code('$app')), 'R', 'trial', '$app', 2, now() + interval '1 day')"
  must $M "select public.hub_invite_redeem('$one', '$app')"; want "the first trial" '"status": "ok"'
  deletion "$one"; must $B "begin"; must $B "$delete"; local deleted=$got
  send $A "select public.hub_invite_redeem('$two', '$app')"; waits $A $B
  must $B "commit"
  answer $A; want "the second trial" '"status": "trial_used"'
  got=$deleted; finish "$one"; passes
}

# 🔒 channels. Keys, locks and signatures are made up: the server can't tell.
must $M "create function pg_temp.rnd(n int) returns text language sql as 'select left(repeat(replace(gen_random_uuid()::text, ''-'', ''A''), n / 32 + 1), n)'"
# The next roster of a channel, as a device uploads it: who signs it, who manages, who else is in it.
must $M "create function pg_temp.roster(p_ch uuid, p_issuer uuid, p_managers uuid[], p_people uuid[]) returns jsonb language sql as \$f\$
  select jsonb_build_object('s', pg_temp.rnd(86), 'wraps', jsonb_object_agg(i.user_id, pg_temp.rnd(151)),
    'h', private.e2e_b64(convert_to(jsonb_build_object('v', 1, 'channel', p_ch, 'epoch', coalesce(max(c.epoch), 0) + 1, 'prev', max(c.grant_hash),
           'key_id', pg_temp.rnd(43), 'issuer', p_issuer, 'roster', jsonb_agg(jsonb_build_object('id', i.user_id, 'kind', 'person', 'device', null,
             'enc', i.enc, 'sig', i.sig, 'manage', i.user_id = any (p_managers)) order by i.user_id::text collate \"C\"))::text, 'UTF8')))
    from public.e2e_identities i left join public.e2e_channels c on c.channel_id = p_ch
   where i.user_id = any (p_managers || p_people) \$f\$"
signed_in() { echo "select set_config('role', 'authenticated', true), set_config('request.jwt.claims', '{\"sub\": \"$1\", \"role\": \"authenticated\"}', true)"; }
# roster <who signs> <who manages> [<who else>]: $sql stores it. The people as P,O.
roster() {
  must $M "select pg_temp.roster('$CH', '$1', '{$2}', '{${3:-}}')"
  sql="select public.e2e_grant('$CH', '$got')"
}
# open_channel <who opens it>: $sql opens a new one in WO with nobody else.
open_channel() {
  must $M "select gen_random_uuid()"; CH=$got
  must $M "select pg_temp.roster('$CH', '$1', '{$1}', '{}')"
  sql="select public.e2e_create_channel('$WO', '$CH', '${CH:0:8}', '$got')"
}
# as_person <person> <sql>: at once, on the third session.
as_person() { must $M "begin"; must $M "$(signed_in "$1")"; ask $M "$2"; local r=$got; must $M "commit"; got=$r; want "a roster" '"epoch": '; }
# vault <who opens it> <who manages> [<who else>]: P, O and N have keys and are in WO; the channel is as told.
vault() {
  people; codes= tokens=
  must $M "insert into public.workspace_members (workspace_id, user_id, role) values ('$WO', '$N', 'member')"
  must $M "insert into private.e2e_people (user_id) select unnest('{$P,$O,$N}'::uuid[])"
  must $M "insert into public.e2e_identities (user_id, enc, sig) select u, 'BA' || pg_temp.rnd(85), 'BA' || pg_temp.rnd(85) from unnest('{$P,$O,$N}'::uuid[]) u"
  open_channel "${!1}"; as_person "${!1}" "$sql"
  [ "$2" = "$1" ] || { roster "${!1}" "$(ids "$2")" "$(ids "${3:-}")"; as_person "${!1}" "$sql"; }
}
ids() { local x r=; for x in ${1//,/ }; do r+="${r:+,}${!x}"; done; echo "$r"; }
members() { must $M "select count(*) from public.channel_members where channel_id = '$CH' and user_id in ($1)"; }

roster_before() {
  step="a 🔒 roster that lets the person in, before the deletion"; vault O O
  roster "$O" "$O" "$P"
  must $A "begin"; must $A "$(signed_in "$O")"; ask $A "$sql"; want "the roster" '"epoch": '
  deletion "$P"; send $B "$delete"; waits $B $A
  must $A "commit"
  answer $B; finish "$P"; passes
}
roster_midway() {
  step="a 🔒 roster that lets the person in, midway when the deletion starts"; vault O O
  roster "$O" "$O" "$P"
  must $A "begin"; must $A "select 1 from public.channels where id = '$CH' for no key update"; must $A "$(signed_in "$O")"
  deletion "$P"; send $B "$delete"; waits $B $A
  ask $A "$sql"; want "the roster" '"epoch": '
  must $A "commit"
  answer $B; finish "$P"; passes
}
roster_after() {
  step="a 🔒 roster that lets the person in, after the deletion began: waits, and is then refused"; vault O O
  roster "$O" "$O" "$P"
  deletion "$P"; must $B "begin"; must $B "$delete"; local deleted=$got
  must $A "begin"; must $A "$(signed_in "$O")"; send $A "$sql"; waits $A $B
  must $B "commit"
  answer $A; want "the roster" 'ERROR 55000 e2e_member'
  must $A "commit"
  got=$deleted; finish "$P"; passes
}
own_roster_after() {
  step="a 🔒 roster by the person, after the deletion began: waits, and is then refused"; vault P P,O
  roster "$P" "$P"
  deletion "$P"; must $B "begin"; must $B "$delete"; local deleted=$got
  must $A "begin"; must $A "$(signed_in "$P")"; send $A "$sql"; waits $A $B
  must $B "commit"
  answer $A; want "the roster" 'ERROR 42501 only who manages this channel'
  must $A "commit"
  got=$deleted; finish "$P"
  roster "$O" "$O"; as_person "$O" "$sql"; passes
}
handed_over() {
  step="a 🔒 channel is handed over while the deletion starts: it goes through"; vault P P O
  roster "$P" "$P,$O"
  must $A "begin"; must $A "$(signed_in "$P")"; ask $A "$sql"; want "the roster" '"epoch": '
  deletion "$P"; send $B "$delete"; waits $B $A
  must $A "commit"
  answer $B; finish "$P"
  roster "$O" "$O"; as_person "$O" "$sql"; passes
}
last_one() {
  step="the other one stops managing a 🔒 channel while the deletion starts: it is refused"; vault P P,O
  roster "$P" "$P" "$O"
  must $A "begin"; must $A "$(signed_in "$P")"; ask $A "$sql"; want "the roster" '"epoch": '
  deletion "$P"; send $B "$delete"; waits $B $A
  must $A "commit"
  answer $B; want "the deletion" 'ERROR 55000 e2e_sole_manager'
  members "'$P', '$O'"; want "both are still in it" '^2$'
  passes
}
two_managers() {
  step="both who manage a 🔒 channel are deleted at once: the second is refused"; vault P P,N O
  deletion "$P"; must $A "begin"; must $A "$delete"; local deleted=$got
  deletion "$N"; send $B "$delete"; waits $B $A
  must $A "commit"
  answer $B; want "the second deletion" 'ERROR 55000 e2e_sole_manager'
  got=$deleted; finish "$P"
  roster "$N" "$N,$O"; as_person "$N" "$sql"
  ask $B "$delete"; finish "$N"
  roster "$O" "$O"; as_person "$O" "$sql"; passes
}
opened_before() {
  step="a 🔒 channel is opened, before the deletion: that is refused"; vault O O
  open_channel "$P"
  must $A "begin"; must $A "$(signed_in "$P")"; ask $A "$sql"; want "the channel" '"epoch": 1'
  deletion "$P"; send $B "$delete"; waits $B $A
  must $A "commit"
  answer $B; want "the deletion" 'ERROR 55000 e2e_sole_manager'
  must $M "select public.hub_delete_channel('$O', '$CH', '${CH:0:8}')"
  ask $B "$delete"; finish "$P"; passes
}
opened_after() {
  step="a 🔒 channel is opened, after the deletion began: waits, and is then refused"; vault O O
  open_channel "$P"
  deletion "$P"; must $B "begin"; must $B "$delete"; local deleted=$got
  must $A "begin"; must $A "$(signed_in "$P")"; send $A "$sql"; waits $A $B
  must $B "commit"
  answer $A; want "the channel" 'ERROR 42501 account_deleting'
  must $A "commit"
  must $M "select count(*) from public.channels where id = '$CH'"; want "channels" '^0$'
  got=$deleted; finish "$P"; passes
}

for x in accept own insert approve approve_own exchange exchange_own rename exchange_other accept_other reply reply_other; do before $x; after $x; done
for x in approve approve_own exchange exchange_own rename exchange_other accept_other reply reply_other call call_other poll poll_other; do midway $x; done
two P O
two O P
cancel_after_deletion
change_after_cancel
cancel_after_auth
trial
roster_before
roster_midway
roster_after
own_roster_after
handed_over
last_one
two_managers
opened_before
opened_after
echo "account_deletion_race: all $passed checks passed"
