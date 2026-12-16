# Runbook: authoring a skill

The deliverable is a skill, a playbook or an instruction file: prose an agent
reads and acts on. Keep only what changes a decision.

**Pick it when** the spec changes how agents work — a new skill, a rewritten
skill, a scoped `AGENTS.md`, a playbook — and the proof is that every path and
command it names resolves.

1. **State the trigger and the decision the skill changes.** A skill that restates
   knowledge already held by a type, a test or a reference page earns nothing:
   point at that structure instead.
   Proof: one sentence naming the trigger and the decision.
2. **Pick the location that owns it:** a skill shipped with HUI at
   `skills/<name>/SKILL.md` plus its entry where the repository lists bundled
   skills; a repository-only skill under `.agents/skills/<name>/SKILL.md`; a
   staff pack under `staff/skills/`. A repository-scoped rule belongs in that
   area's `AGENTS.md`, not in a new skill.
   Proof: the chosen path.
3. **Write the frontmatter as name and description only.** `name` equals the
   directory in lowercase kebab case, and `description` is one sentence naming the
   trigger; wiring lives in the pipeline or settings that run it, never in a
   skill's frontmatter.
   Proof: the first lines of the file.
4. **Write steps with observable endings:** a command that exists, a path that
   resolves from the skill's own directory, and a stated proof per step. Point at
   the owning skill or test instead of restating its rules.
   Proof: each step traced to a command or path that exists.
5. **Delete what the change replaces.** A skill that grew a second copy of a rule
   another file states is the defect this runbook exists to prevent; check the
   neighbours that cite it.
   Proof: the deleted lines and the files that pointed at them.
6. **Validate:** every referenced path exists, the frontmatter parses, and every
   named command exists in the repository's task list or source. When the skill is
   shipped, run the check that owns shipped skills.
   Proof: each command with its exit.
7. **When the change alters agent behaviour and not only wording, the proof is an
   eval** (`eval.md`), not a reread.
   Proof: the eval result, or `n/a: wording only`.

## Finish

`status: ok` when the skill is in place, its references resolve and the shipped
check passes, `failed` when a validator is red, `blocked` when the location the
skill needs does not exist yet. A `docs:`-typed pull request follows from the pr
node: say what the skill now decides and what was deleted.
