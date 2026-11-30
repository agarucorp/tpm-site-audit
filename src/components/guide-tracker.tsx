"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { BulletMark, Mark } from "@prisma/client";
import { bulletRef, CHECKS } from "@/lib/checks";
import { markLine, updateLineEvidence, type LineEvidence, type LinePhase } from "@/lib/actions";
import { CARD_LABEL, cardLines, cardState, lineState, needsFix, LINE_LABEL } from "@/lib/workflow";
import { hrefOf } from "@/lib/format";
import { useActor } from "./role-provider";
import { useAction, useOptimisticRecord } from "./use-action";

const STICKY = ["yellow", "blue", "green", "pink", "orange", "violet"] as const;

type LineMark = Pick<BulletMark, "firstPass" | "retest" | "finding" | "owner" | "screenshotLinks" | "retestResult">;
const EMPTY: LineMark = { firstPass: null, retest: null, finding: "", owner: "", screenshotLinks: [], retestResult: "" };

export function GuideTracker({
  auditId,
  marks,
  editable,
  stage1Done,
  comingSoon,
}: {
  auditId: string;
  marks: BulletMark[];
  editable: boolean;
  stage1Done: boolean;
  comingSoon: ReactNode;
}) {
  return (
    <div className="guide-grid" data-testid="guide-tracker">
      {CHECKS.map((c, i) => {
        const state = cardState(marks, c.number);
        const lines = cardLines(marks, c.number);
        const done = lines.filter((l) => l.state !== "open").length;
        return (
          <article
            key={c.number}
            className={`guide-card sticky-${STICKY[i % STICKY.length]} card-${state}`}
            data-testid={`card-${c.code}`}
            data-state={state}
          >
            <header className="guide-card-head">
              <span className="guide-card-code mono">{c.code}</span>
              <h3 className="guide-card-title">{c.title}</h3>
              <span className={`card-tag tag-${state}`} data-testid={`card-${c.code}-state`}>
                {CARD_LABEL[state]}
              </span>
            </header>
            <ul className="lines">
              {lines.map((l) => (
                <GuideLine
                  key={l.bullet}
                  auditId={auditId}
                  checkNumber={c.number}
                  bullet={l.bullet}
                  text={l.text}
                  serverMark={l.mark ?? EMPTY}
                  editable={editable}
                  stage1Done={stage1Done}
                />
              ))}
            </ul>
            <div className="guide-card-foot mono">
              {done}/{lines.length} marked
            </div>
            {c.number === 12 && comingSoon}
          </article>
        );
      })}
    </div>
  );
}

function GuideLine({
  auditId,
  checkNumber,
  bullet,
  text,
  serverMark,
  editable,
  stage1Done,
}: {
  auditId: string;
  checkNumber: number;
  bullet: number;
  text: string;
  serverMark: LineMark;
  editable: boolean;
  stage1Done: boolean;
}) {
  const ref = bulletRef(checkNumber, bullet);
  const actor = useActor();
  const { pending, error, setError, run } = useAction();
  const [mark, applyOptimistic] = useOptimisticRecord(serverMark);
  const state = lineState(mark);
  const failedOnce = mark.firstPass === "CROSS" || mark.retest !== null;
  const [open, setOpen] = useState(needsFix(state));
  useEffect(() => {
    if (needsFix(state)) setOpen(true);
  }, [state]);

  const setMark = (phase: LinePhase, value: Mark) => {
    const current = phase === "first" ? mark.firstPass : mark.retest;
    const next = current === value ? null : value;
    run(
      () => markLine(auditId, checkNumber, bullet, phase, next, actor),
      undefined,
      () => applyOptimistic(phase === "first" ? { firstPass: next } : { retest: next }),
    );
  };
  const saveEvidence = (patch: LineEvidence) =>
    run(
      () => updateLineEvidence(auditId, checkNumber, bullet, patch, actor),
      undefined,
      () => applyOptimistic(patch as Partial<LineMark>),
    );
  const firstLocked = !editable || pending || mark.retest !== null;

  return (
    <li className={`line line-${state}`} data-testid={`line-${ref}`} data-state={state}>
      <div className="line-row">
        <span className="line-ref mono">{ref.slice(3)}</span>
        <span className="line-text">{text}</span>
        <span className="line-marks" role="group" aria-label={`${ref} first pass`}>
          <button
            type="button"
            className={`mark-btn mark-check ${mark.firstPass === "CHECK" ? "on" : ""}`}
            aria-pressed={mark.firstPass === "CHECK"}
            aria-label={`${ref} done`}
            title="Done"
            disabled={firstLocked}
            onClick={() => setMark("first", "CHECK")}
            data-testid={`line-${ref}-check`}
          >
            ✓
          </button>
          <button
            type="button"
            className={`mark-btn mark-cross ${mark.firstPass === "CROSS" ? "on" : ""}`}
            aria-pressed={mark.firstPass === "CROSS"}
            aria-label={`${ref} failed`}
            title="Failed"
            disabled={firstLocked}
            onClick={() => setMark("first", "CROSS")}
            data-testid={`line-${ref}-cross`}
          >
            ✗
          </button>
        </span>
      </div>

      {failedOnce && (
        <div className="line-history">
          {mark.firstPass === "CROSS" && <span className="hist-tag tag-fail">✗ Stage 1</span>}
          {state === "reopened" && <span className="hist-tag tag-fail">Reopened in review</span>}
          {mark.retest === "CHECK" && <span className="hist-tag tag-fixed">✓ Fixed + retested</span>}
          {mark.retest === "CROSS" && state === "failed" && <span className="hist-tag tag-fail">✗ Retest failed</span>}
          <span className="muted small">{LINE_LABEL[state]}</span>
          <button className="link-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
            {open ? "Hide evidence" : "Evidence"}
          </button>
        </div>
      )}

      {failedOnce && open && (
        <Evidence
          refId={ref}
          mark={mark}
          editable={editable && !pending}
          onSave={saveEvidence}
          retest={
            <span className="retest-marks" role="group" aria-label={`${ref} retest`}>
              <button
                type="button"
                className={`btn btn-sm ${mark.retest === "CHECK" ? "btn-ok" : ""}`}
                aria-pressed={mark.retest === "CHECK"}
                disabled={!editable || pending || !stage1Done}
                title={stage1Done ? "" : "Stage 2 opens when every line is marked"}
                onClick={() => setMark("retest", "CHECK")}
                data-testid={`line-${ref}-fixed`}
              >
                ✓ Fixed
              </button>
              <button
                type="button"
                className={`btn btn-sm ${mark.retest === "CROSS" ? "btn-fail" : ""}`}
                aria-pressed={mark.retest === "CROSS"}
                disabled={!editable || pending || !stage1Done}
                onClick={() => setMark("retest", "CROSS")}
                data-testid={`line-${ref}-failing`}
              >
                ✗ Still failing
              </button>
            </span>
          }
        />
      )}

      {error && (
        <div className="line-error" role="alert">
          {error}
          <button className="link-btn" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
    </li>
  );
}

function Evidence({
  refId,
  mark,
  editable,
  onSave,
  retest,
}: {
  refId: string;
  mark: LineMark;
  editable: boolean;
  onSave: (patch: LineEvidence) => void;
  retest: ReactNode;
}) {
  const [finding, setFinding] = useState(mark.finding);
  const [owner, setOwner] = useState(mark.owner);
  const [result, setResult] = useState(mark.retestResult);
  const [link, setLink] = useState("");
  useEffect(() => setFinding(mark.finding), [mark.finding]);
  useEffect(() => setOwner(mark.owner), [mark.owner]);
  useEffect(() => setResult(mark.retestResult), [mark.retestResult]);

  const addLink = () => {
    const v = link.trim();
    if (!v) return;
    onSave({ screenshotLinks: [...mark.screenshotLinks, v] });
    setLink("");
  };

  return (
    <div className="evidence" data-testid={`line-${refId}-evidence`}>
      <label className="span-2">
        <span>What failed</span>
        <input
          className="input"
          value={finding}
          disabled={!editable}
          placeholder="Page + element + what's wrong"
          onChange={(e) => setFinding(e.target.value)}
          onBlur={() => finding !== mark.finding && onSave({ finding })}
          data-testid={`line-${refId}-finding`}
        />
      </label>
      <label>
        <span>Owner</span>
        <input
          className="input"
          value={owner}
          disabled={!editable}
          placeholder="Who fixes this"
          onChange={(e) => setOwner(e.target.value)}
          onBlur={() => owner !== mark.owner && onSave({ owner })}
          data-testid={`line-${refId}-owner`}
        />
      </label>
      <label>
        <span>Retest result</span>
        <input
          className="input"
          value={result}
          disabled={!editable}
          placeholder="Outcome after the fix"
          onChange={(e) => setResult(e.target.value)}
          onBlur={() => result !== mark.retestResult && onSave({ retestResult: result })}
          data-testid={`line-${refId}-retest`}
        />
      </label>
      <div className="span-2">
        <span className="field-label">Screenshots</span>
        {mark.screenshotLinks.length > 0 && (
          <ul className="links">
            {mark.screenshotLinks.map((l, i) => (
              <li key={`${l}-${i}`}>
                <a href={hrefOf(l)} target="_blank" rel="noreferrer" className="mono">
                  {l}
                </a>
                {editable && (
                  <button className="link-btn" onClick={() => onSave({ screenshotLinks: mark.screenshotLinks.filter((_, j) => j !== i) })}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {editable && (
          <div className="inline-add">
            <input
              className="input"
              value={link}
              placeholder="https://… (Drive, Loom, CleanShot)"
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addLink();
                }
              }}
              data-testid={`line-${refId}-link`}
            />
            <button className="btn btn-sm" onClick={addLink} disabled={!link.trim()}>
              Add
            </button>
          </div>
        )}
      </div>
      <div className="span-2 retest-row">
        <span className="field-label">Stage 2 retest</span>
        {retest}
      </div>
    </div>
  );
}
