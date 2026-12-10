-- Run against an isolated database after the optional-template-players migration.
-- Uses the real intake RPC. Fixtures and submissions are rolled back; no mail.
begin;
set local statement_timeout = '30s';

do $test$
declare
  test_user uuid := gen_random_uuid();
  test_org uuid := gen_random_uuid();
  test_team uuid := gen_random_uuid();
  test_player uuid := gen_random_uuid();
  other_player uuid := gen_random_uuid();
  team_record text := 'rec'||substr(replace(gen_random_uuid()::text,'-',''),1,14);
  payload jsonb;
  summary jsonb;
  prior_code text;
  item public.approvals_submissions;
  org_track text;
  media text;
  player_id uuid;
begin
  if has_function_privilege('anon','public.approvals_create_submission(uuid,text,jsonb)','execute')
    or has_function_privilege('authenticated','public.approvals_create_submission(uuid,text,jsonb)','execute')
    or not has_function_privilege('service_role','public.approvals_create_submission(uuid,text,jsonb)','execute') then
    raise exception 'Intake RPC must remain service-only';
  end if;
  insert into auth.users(id,email) values(test_user,'qa-template-'||test_user||'@example.test');
  insert into public.teams(id,airtable_rec_id,name) values(test_team,team_record,'QA optional template players');
  update public.team_portal_users set team_id=test_team,image_rights_approvals=true where user_id=test_user;
  insert into public.approvals_organizations(id,name,org_code,team_airtable_rec_id)
    values(test_org,'QA optional template players','Q'||upper(substr(replace(test_org::text,'-',''),1,4)),team_record);
  insert into public.approvals_players(id,airtable_rec_id,full_name,team_airtable_rec_ids) values
    (test_player,'rec'||substr(replace(test_player::text,'-',''),1,14),'QA Known Player',array[team_record]),
    (other_player,'rec'||substr(replace(other_player::text,'-',''),1,14),'QA Other Team Player',array['recOtherTeam00000']);
  payload := jsonb_build_object(
    'mediaType','graphic','productKind','neither','alreadyUsed',true,'isTemplate',true,'materialTypeCode','other',
    'playerIds','[]'::jsonb,'newSponsorNames',jsonb_build_array('QA Template Sponsor'),
    'platformControl',jsonb_build_array('club'),'usageChannels',jsonb_build_array('social_media'),
    'firstUseDate',current_date::text,'links',jsonb_build_array('https://example.test/qa-template.png'),'files','[]'::jsonb
  );

  foreach org_track in array array['standard','streamlined'] loop
    update public.approvals_organizations set track=org_track::public.approvals_org_track,streamlined_fee_paid=(org_track='streamlined') where id=test_org;
    summary := public.approvals_create_submission(test_user,'qa-template@example.test',payload||jsonb_build_object('idempotencyKey',gen_random_uuid()));
    select * into strict item from public.approvals_submissions where id=(summary->>'id')::uuid;
    if not item.is_template or item.already_used or item.track<>'pre_approval'
      or (item.reply_by-item.received_at) is distinct from interval '120 hours'
      or summary->'players'<>'[]'::jsonb then
      raise exception 'A % club template must accept unknown players and retain pre-approval routing',org_track;
    end if;
    prior_code := item.submission_code;
    summary := public.approvals_create_submission(test_user,'qa-template@example.test',
      payload||jsonb_build_object('revisionOf',prior_code,'idempotencyKey',gen_random_uuid()));
    select * into strict item from public.approvals_submissions where id=(summary->>'id')::uuid;
    if item.version<>2 or item.prior_submission_id is null or summary->'players'<>'[]'::jsonb then
      raise exception 'Template resubmissions must also accept unknown players';
    end if;
  end loop;

  summary := public.approvals_create_submission(test_user,'qa-template@example.test',
    payload||jsonb_build_object('playerIds',jsonb_build_array(test_player),'idempotencyKey',gen_random_uuid()));
  if jsonb_array_length(summary->'players')<>1 then raise exception 'Direct RPC calls must still validate any supplied player references'; end if;

  update public.approvals_players set is_active=false where id=test_player;
  foreach player_id in array array[test_player,other_player,gen_random_uuid()] loop
    begin
      perform public.approvals_create_submission(test_user,'qa-template@example.test',
        payload||jsonb_build_object('playerIds',jsonb_build_array(player_id),'idempotencyKey',gen_random_uuid()));
      raise exception 'Unexpected acceptance of an inactive, foreign or nonexistent player';
    exception when sqlstate 'P0001' then
      if sqlerrm<>'players_invalid' then raise; end if;
    end;
  end loop;

  foreach media in array array['graphic','video','product_mockup'] loop
    begin
      perform public.approvals_create_submission(test_user,'qa-template@example.test',
        payload||jsonb_build_object('mediaType',media,'isTemplate',(media<>'graphic'),'idempotencyKey',gen_random_uuid()));
      raise exception 'Unexpected acceptance of an ordinary submission without players';
    exception when sqlstate 'P0001' then
      if sqlerrm<>'players_required' then raise; end if;
    end;
  end loop;

  begin
    perform public.approvals_create_submission(test_user,'qa-template@example.test',
      payload||jsonb_build_object('newSponsorNames','[]'::jsonb,'idempotencyKey',gen_random_uuid()));
    raise exception 'Unexpected template acceptance without a sponsor';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'sponsors_required' then raise; end if;
  end;
  begin
    perform public.approvals_create_submission(test_user,'qa-template@example.test',
      payload||jsonb_build_object('newSponsorNames',jsonb_build_array('QA Sponsor A','QA Sponsor B'),'idempotencyKey',gen_random_uuid()));
    raise exception 'Unexpected template acceptance with multiple sponsors';
  exception when sqlstate 'P0001' then
    if sqlerrm<>'template_one_sponsor' then raise; end if;
  end;
end;
$test$;

rollback;
select 'Passed: new/revised templates allow unknown players; sponsor, roster, non-template and service-only rules retained; fixtures rolled back.' as verification;
