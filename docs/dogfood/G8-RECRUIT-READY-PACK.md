# G8 recruit-ready pack (prep only — gate OPEN)

Status: **prep only**. No participant has been recruited, invited, or
run through this pack, and nothing here is external validation.
The M4 external gate (G8) stays **OPEN/unproven** until real
independent participants complete the kit in
[M4-EXTERNAL-VALIDATION.md](./M4-EXTERNAL-VALIDATION.md) and the
results matrix meets that document's predefined gate. Do not send
the invitation below without the operator's explicit approval for
the named recipients. No fake users, no rehearsal counts as a
participant, no incentive/spend is authorized by this pack.

## Who to recruit (screening, from the kit's independence rule)

- Independent engineer: did not build bikinpakeai, has not seen the
  facilitator answer key, no stake in the outcome.
- Uses an AI coding harness (any of the supported BYO harnesses) on
  their own machine/account; bikinpakeai never supplies credentials.
- Screening records, anonymized: repository stack/domain and CLI
  agent family. The fixed cohort target is 5 independent engineers
  on 5 materially different repositories spanning at least 3 CLI
  agent families; a candidate who would duplicate an already-filled
  repo profile is waitlisted, not counted.
- Can state, before the session, what "ready to release" should mean
  for a change they did not write (baseline decision-accuracy probe).
- Exclude: anyone who has read `tests/m4-external-validation-prep`
  fixtures or the scenario answer key.

## Invitation template (send only with operator approval)

> Subject: 60–90-min study — can you tell if an AI-written change is
> actually ready to ship?
>
> We are validating bikinpakeai, a spec/evidence control plane for
> AI-assisted development. In a 60–90 minute session you would take
> a change in your own repository through the core workflow with
> your own agent, then interpret six prepared scenarios, answering
> for each whether the change is ready to release and what evidence
> supports that. No account,
> payment, or credential is requested; you use your own machine and
> harness. Sessions are recorded only with your consent, notes are
> anonymized, and you may stop at any time. Reply with two times
> that suit you and the harness you normally use.

## Scheduling + consent checklist (facilitator, per participant)

- [ ] Independence screen passed and recorded (no answer-key access).
- [ ] Consent captured: recording yes/no, anonymized notes, stop-anytime.
- [ ] No-secrets reminder sent: never paste tokens/keys into the
      workspace, snapshot, export, or chat during the session.
- [ ] Cohort-mix tracker updated before outreach: anonymized rows
      P1–P5 with repo stack/domain + agent family; outreach stops
      for profiles that would break the 5-repo/3-family target.
- [ ] Setup per protocol: shipped build local, bridge available for
      the participant's own repo (S1–S2), S3–S8 fixture states
      prepared and labeled mock in results; facilitator key kept
      out of the participant's copy.
- [ ] Results row created from `examples/dogfood-m4-prep/results-template.json`
      with participant id anonymized (P1, P2, …), never a real name
      in the repo.
- [ ] Session date/timezone and facilitator recorded; deviations
      from the protocol logged, not silently corrected.

## After the cohort

Score only complete assessable rows against the kit's rubric; an
incomplete cohort leaves G8 OPEN/INCONCLUSIVE. Publish the matrix
with the gate verdict exactly as computed — a failed gate is a
result, not a reason to recruit until it passes.
