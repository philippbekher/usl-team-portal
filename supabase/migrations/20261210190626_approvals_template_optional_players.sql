-- Graphic templates can be approved before the team knows the players.
-- Preserve roster checks for any players supplied, all non-template requirements,
-- and the existing function's ownership, grants, routing and security settings.
do $migration$
declare
  definition text;
  original_condition constant text := $old$if cardinality(v_player_ids) = 0 then$old$;
  template_condition constant text := $new$if not v_is_template and cardinality(v_player_ids) = 0 then$new$;
begin
  definition := pg_get_functiondef('public.approvals_create_submission(uuid,text,jsonb)'::regprocedure);
  if (length(definition) - length(replace(definition, original_condition, ''))) / length(original_condition) <> 1
    or position('coalesce(p_payload ->> ''mediaType'', '''') = ''graphic''' in definition) = 0 then
    raise exception 'Unexpected intake function definition; inspect before allowing templates without players';
  end if;
  execute replace(definition, original_condition, template_condition);
end;
$migration$;
