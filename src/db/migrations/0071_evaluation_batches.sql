CREATE TABLE evaluation_batches (
  id TEXT PRIMARY KEY NOT NULL,
  set_id TEXT REFERENCES evaluation_sets(id) ON DELETE SET NULL,
  environment_id TEXT REFERENCES environments(id) ON DELETE SET NULL,
  settings TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '{}',
  case_revisions TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE INDEX evaluation_batches_set_idx ON evaluation_batches(set_id,created_at);
CREATE INDEX evaluation_batches_env_idx ON evaluation_batches(environment_id,created_at);
ALTER TABLE evaluation_runs ADD COLUMN batch_id TEXT REFERENCES evaluation_batches(id);
CREATE INDEX evaluation_runs_batch_idx ON evaluation_runs(batch_id);

CREATE TABLE evaluation_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES evaluation_runs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  agent TEXT NOT NULL,
  model TEXT NOT NULL,
  answer TEXT NOT NULL,
  tool_calls TEXT NOT NULL,
  duration_ms INTEGER,
  turns INTEGER,
  usage TEXT,
  error TEXT,
  session_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(run_id,position)
);
CREATE TABLE evaluation_scores (
  id TEXT PRIMARY KEY NOT NULL,
  attempt_id TEXT NOT NULL REFERENCES evaluation_attempts(id) ON DELETE CASCADE,
  scorer TEXT NOT NULL,
  passed INTEGER,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX evaluation_scores_attempt_idx ON evaluation_scores(attempt_id,created_at);

INSERT INTO evaluation_batches(id,environment_id,settings,version,case_revisions,status,created_at,finished_at)
SELECT r.id,c.environment_id,
 json_object('judgeAgent',r.judge_agent,'judgeModel',r.judge_model,'requested',r.requested),
 json_object(c.id,json_object('commit',r.git_commit,'changes',json_array())),
 json_array(json_object('id',r.case_id,'expectedHash',NULL,'agent',json_extract(c.snapshot,'$.context.agent'),'model',json_extract(c.snapshot,'$.context.model'))),
 r.status,r.created_at,CASE WHEN r.status!='running' THEN r.created_at END
FROM evaluation_runs r JOIN evaluation_cases c ON c.id=r.case_id;
UPDATE evaluation_runs SET batch_id=id;
INSERT INTO evaluation_attempts(id,run_id,position,agent,model,answer,tool_calls,error,created_at)
SELECT coalesce(a.value->>'id',r.id||':'||a.key),r.id,a.key,
 coalesce(c.snapshot->>'$.context.agent','claude-code'),coalesce(c.snapshot->>'$.context.model',''),
 coalesce(a.value->>'answer',''),'[]',a.value->>'error',r.created_at
FROM evaluation_runs r JOIN evaluation_cases c ON c.id=r.case_id, json_each(r.attempts) a;
INSERT INTO evaluation_scores(id,attempt_id,scorer,passed,reason,created_at)
SELECT t.id,t.id,json_object('kind','ai','agent',r.judge_agent,'model',r.judge_model),
 a.value->>'passed',coalesce(a.value->>'reason',''),r.created_at
FROM evaluation_runs r,json_each(r.attempts) a JOIN evaluation_attempts t ON t.run_id=r.id AND t.position=a.key
WHERE json_type(a.value,'$.passed') IS NOT NULL;
