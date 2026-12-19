import { scrubSecrets, type Thread, type Checkpoint, mergeCheckpoints, renderCheckpoint } from "./threads";
import type { Plan } from "./memories";

export interface ProjectFact {
  label: string;
  value: string;
  proposed?: string | null;
}

export async function projectFacts(db: D1Database, userId: string, threadId: string) {
  return (await db.prepare(`SELECT f.label, f.value, f.proposed FROM project_facts f
    JOIN threads t ON t.id=f.thread_id WHERE t.user_id=? AND t.id=? ORDER BY f.label`)
    .bind(userId, threadId).all<ProjectFact>()).results;
}

// Stable labels let a later checkpoint flag a changed constraint without guessing from prose.
export function pinStatement(db: D1Database, threadId: string, fact: ProjectFact, plan: Plan) {
  return db.prepare(`INSERT INTO project_facts(thread_id,label,value)
    SELECT ?1,?2,?3 WHERE EXISTS (SELECT 1 FROM project_facts WHERE thread_id=?1 AND label=?2)
      OR (SELECT count(*) FROM project_facts WHERE thread_id=?1)<20
    ON CONFLICT(thread_id,label) DO UPDATE SET proposed=excluded.value
    WHERE ?4='pro' AND project_facts.value<>excluded.value`)
    .bind(threadId, scrubSecrets(fact.label.trim()), scrubSecrets(fact.value.trim()), plan);
}

export function projectBrief(thread: Thread, checkpoints: Checkpoint[], facts: ProjectFact[]) {
  if (!checkpoints.length) return thread.title;
  const m = mergeCheckpoints(checkpoints);
  const pins = facts.map(f => `- ${f.label}: ${f.value}`);
  return [`# ${thread.title}`, pins.length ? ["Current project constraints", ...pins].join("\n") : "",
    renderCheckpoint({ state: m.latest.body.state, goal: m.goal?.value as string | undefined,
      next_steps: m.next_steps?.value as string[] | undefined, open_questions: m.open_questions?.value as string[] | undefined,
      decisions: m.decisions, verbatim: m.verbatim, artifacts: m.artifacts })].filter(Boolean).join("\n\n");
}

export async function handoffStats(db: D1Database) {
  const row = await db.prepare(`SELECT coalesce(sum(saved),0) AS saved_users,
    count(CASE WHEN days>0 THEN 1 END) AS resumed, count(CASE WHEN days>1 THEN 1 END) AS repeated,
    coalesce(sum(same),0) AS same, coalesce(sum(cross),0) AS cross FROM
    (SELECT user_id,max(action='save') AS saved,count(DISTINCT CASE WHEN action!='save' THEN day END) AS days,
      max(action='same') AS same,max(action='cross') AS cross FROM handoff_days GROUP BY user_id)`).first<
      { saved_users:number; resumed:number; repeated:number; same:number; cross:number }>();
  const feedback = await db.prepare("SELECT answer,count(*) AS n FROM handoff_feedback GROUP BY answer").all<{answer:string;n:number}>();
  return { ...row!, feedback: feedback.results };
}

export function latestChanges(checkpoints: Checkpoint[]): string {
  if (checkpoints.length < 2) return "";
  const latest = checkpoints[0].body;
  const before = mergeCheckpoints(checkpoints.slice(1));
  const changes = [
    latest.state !== before.latest.body.state && `Progress: ${latest.state}`,
    latest.goal && latest.goal !== before.goal?.value && `Goal: ${latest.goal}`,
    ...(latest.decisions ?? []).filter(d => !before.decisions.includes(d)).map(d => `Decision: ${d}`),
    latest.next_steps && JSON.stringify(latest.next_steps) !== JSON.stringify(before.next_steps?.value) && `Next: ${latest.next_steps.join("; ")}`,
    latest.open_questions && JSON.stringify(latest.open_questions) !== JSON.stringify(before.open_questions?.value) && `Questions: ${latest.open_questions.join("; ")}`
  ].filter(Boolean);
  return changes.length ? ["Changes in the latest checkpoint", ...changes].join("\n") : "";
}
