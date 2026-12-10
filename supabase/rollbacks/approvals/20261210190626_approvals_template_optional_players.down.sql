-- Restore the former player requirement for new submissions. Existing approved
-- or pending templates, including those without players, remain unchanged.
do $migration$
declare
  definition text;
  template_condition constant text := $new$if not v_is_template and cardinality(v_player_ids) = 0 then$new$;
  original_condition constant text := $old$if cardinality(v_player_ids) = 0 then$old$;
begin
  definition := pg_get_functiondef('public.approvals_create_submission(uuid,text,jsonb)'::regprocedure);
  if (length(definition) - length(replace(definition, template_condition, ''))) / length(template_condition) <> 1 then
    raise exception 'Unexpected intake function definition; inspect before restoring the player requirement';
  end if;
  execute replace(definition, template_condition, original_condition);
end;
$migration$;
