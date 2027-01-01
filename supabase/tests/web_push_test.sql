-- pgTAP tests for the Web Push migration. Run with `supabase test db`.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(28);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'a@push.test'),
  ('00000000-0000-0000-0000-00000000000b', 'b@push.test');

insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values
  ('00000000-0000-0000-0000-00000000000a', 'https://fcm.googleapis.com/a', 'k', 's'),
  ('00000000-0000-0000-0000-00000000000b', 'https://fcm.googleapis.com/b', 'k', 's');

-- One session for user A, replaced by every case.
create function pg_temp.session(
  duration_s int, elapsed_ms bigint, started_ago interval,
  paused boolean default false, ended boolean default false
) returns void language sql as $$
  delete from public.pomodoros where user_id = '00000000-0000-0000-0000-00000000000a';
  insert into public.pomodoros (user_id, duration, elapsed, started_at, paused_at, ended_at)
  values ('00000000-0000-0000-0000-00000000000a', duration_s, elapsed_ms, now() - started_ago,
    case when paused then now() end, case when ended then now() end);
$$;
create function pg_temp.due() returns int language sql as
  'select count(*)::int from public.due_pomodoro_pushes()';

select pg_temp.session(1500, 0, interval '25 minutes 5 seconds');
select is(pg_temp.due(), 1, 'duration is read as seconds');
select pg_temp.session(1500, 0, interval '24 minutes 50 seconds');
select is(pg_temp.due(), 0, 'not before the end');
select pg_temp.session(1500, 1490000, interval '15 seconds');
select is(pg_temp.due(), 1, 'elapsed is read as milliseconds (resumed session)');
select pg_temp.session(1500, 1490000, interval '5 seconds');
select is(pg_temp.due(), 0, 'resumed session with time left');
select pg_temp.session(1500, 0, interval '26 minutes', paused => true);
select is(pg_temp.due(), 0, 'paused');
select pg_temp.session(1500, 0, interval '26 minutes', ended => true);
select is(pg_temp.due(), 0, 'ended');
select pg_temp.session(1500, 1500000, interval '1 second');
select is(pg_temp.due(), 0, 'resumed after the time was already up');
select pg_temp.session(1500, 0, interval '30 minutes 1 second');
select is(pg_temp.due(), 0, 'stale: ended more than 5 minutes ago');
select pg_temp.session(1500, 0, interval '29 minutes 59 seconds');
select is(pg_temp.due(), 1, 'ended just under 5 minutes ago');

select pg_temp.session(1500, 0, interval '26 minutes');
update public.profiles set pomodoro_mode = 'countup' where id = '00000000-0000-0000-0000-00000000000a';
select is(pg_temp.due(), 0, 'count-up');
update public.profiles set pomodoro_mode = 'countdown' where id = '00000000-0000-0000-0000-00000000000a';
update public.push_subscriptions set pomodoro_enabled = false;
select is(pg_temp.due(), 0, 'turned off on the device');
update public.push_subscriptions set pomodoro_enabled = true;

-- Dispatch: nothing without the Vault entries, one request with them.
delete from vault.secrets where name in ('push_function_url', 'push_cron_secret');
select lives_ok('select public.dispatch_due_pushes()', 'dispatch without Vault entries');
select vault.create_secret('https://example.test/functions/v1/send-push', 'push_function_url');
select vault.create_secret('test-secret', 'push_cron_secret');
select public.dispatch_due_pushes();
select is(
  (select count(*)::int from net.http_request_queue where url like 'https://example.test/%'),
  1, 'dispatch calls the function when something is due');

select is((select count(*)::int from public.claim_due_pushes()), 1, 'first claim');
select is((select count(*)::int from public.claim_due_pushes()), 0, 'second claim is empty');
select public.dispatch_due_pushes();
select is(
  (select count(*)::int from net.http_request_queue where url like 'https://example.test/%'),
  1, 'no request once claimed');

update public.pomodoros set started_at = started_at + interval '30 seconds';
select is((select count(*)::int from public.claim_due_pushes()), 1, 'a new end time is a new delivery');

-- Two users, as the API sees them.
set local role authenticated;
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select results_eq('select endpoint from public.push_subscriptions',
  $$values ('https://fcm.googleapis.com/b'::text)$$, 'only own rows are visible');
delete from public.push_subscriptions where endpoint = 'https://fcm.googleapis.com/a';
update public.push_subscriptions set sound = false where endpoint = 'https://fcm.googleapis.com/a';
select throws_ok(
  $$insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
    values ('00000000-0000-0000-0000-00000000000a', 'https://fcm.googleapis.com/x', 'k', 's')$$,
  '42501', null, 'cannot insert for another user');
select throws_ok(
  $$insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
    values ('00000000-0000-0000-0000-00000000000b', 'https://fcm.googleapis.com/a', 'k', 's')
    on conflict (endpoint) do update set user_id = excluded.user_id$$,
  '42501', null, 'cannot take over another user''s endpoint');
select throws_ok(
  $$insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
    values ('00000000-0000-0000-0000-00000000000b', 'http://fcm.googleapis.com/y', 'k', 's')$$,
  '23514', null, 'https only');
select throws_ok('select * from public.push_deliveries', '42501', null, 'deliveries are closed');
select throws_ok('select * from public.claim_due_pushes()', '42501', null, 'users cannot claim');
select throws_ok('select * from public.due_pomodoro_pushes()', '42501', null, 'users cannot list due');
select throws_ok('select public.dispatch_due_pushes()', '42501', null, 'users cannot dispatch');

set local role anon;
select throws_ok('select * from public.push_subscriptions', '42501', null, 'anon has no access');
reset role;
select is(
  (select count(*)::int from public.push_subscriptions
    where endpoint = 'https://fcm.googleapis.com/a' and sound),
  1, 'the other user''s row was neither deleted nor changed');

update public.pomodoros set started_at = started_at + interval '30 seconds';
set local role service_role;
select is((select count(*)::int from public.claim_due_pushes()), 1, 'service_role can claim');
reset role;

select * from finish();
rollback;
