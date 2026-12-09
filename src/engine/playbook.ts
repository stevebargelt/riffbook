// A Playbook: the Skills a Session may use, the ones that may be Interviewer (the first
// starts), and the route of Steps. The built-in Discovery Playbook is the editable file
// src/playbooks/discovery.json; `parsePlaybook` checks it when the agent host starts.

export interface Step {
  step: string;
  /** The Skills that produce this Step, as `<plugin>:<skill>`. */
  skills: string[];
}

export interface Playbook {
  name: string;
  /** Every Skill a Job may run, as `<plugin>:<skill>`. */
  skills: string[];
  /** The Skills that may be Interviewer; the first is the starting Interviewer. */
  interviewers: string[];
  route: Step[];
}

const SKILL = /^[\w.-]+:[\w.-]+$/;

/** The Playbook in `json`, or an error naming what is wrong with it. */
export function parsePlaybook(json: unknown): Playbook {
  const fail = (why: string): never => {
    throw new Error(`The Playbook is not valid: ${why}.`);
  };
  if (typeof json !== "object" || json === null) fail("it is not an object");
  const { name, skills, interviewers, route } = json as Record<string, unknown>;
  if (typeof name !== "string" || name === "") fail("`name` is missing");
  const skillList = (value: unknown, field: string): string[] => {
    if (!Array.isArray(value)) return fail(`\`${field}\` is not a list`);
    for (const skill of value)
      if (typeof skill !== "string" || !SKILL.test(skill))
        fail(`\`${field}\` has ${JSON.stringify(skill)}, not a <plugin>:<skill> name`);
    return [...(value as string[])];
  };
  const allowed = skillList(skills, "skills");
  const voiced = skillList(interviewers, "interviewers");
  if (voiced.length === 0) fail("`interviewers` is empty");
  for (const skill of voiced) if (!allowed.includes(skill)) fail(`interviewer ${skill} is not in \`skills\``);
  if (!Array.isArray(route) || route.length === 0) fail("`route` is missing");
  const steps = (route as unknown[]).map((step, index): Step => {
    const { step: stepName, skills: producers } = (step ?? {}) as Record<string, unknown>;
    if (typeof stepName !== "string" || stepName === "") fail(`route step ${index + 1} has no name`);
    const list = skillList(producers, `route.${stepName}.skills`);
    for (const skill of list)
      if (!allowed.includes(skill)) fail(`${skill} in ${stepName} is not in \`skills\``);
    return { step: stepName as string, skills: list };
  });
  return { name: name as string, skills: allowed, interviewers: voiced, route: steps };
}
