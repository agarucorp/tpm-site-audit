"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FullAudit } from "@/lib/queries";
import { GUIDE, PROCESS_STEPS } from "@/lib/checks";
import { comingSoonVerified, deriveStage, STAGE_LABEL, summarize } from "@/lib/workflow";
import { deleteAudit, updateAuditDetails } from "@/lib/actions";
import { formatDate, formatDateTime, hostOf, hrefOf, toDateInput } from "@/lib/format";
import { useRole } from "./role-provider";
import { useAction } from "./use-action";
import { GuideTracker } from "./guide-tracker";
import { ComingSoonSection } from "./coming-soon-section";
import { SignoffPanel } from "./signoff-panel";
import { Activity } from "./activity";
import { AuditPromptButton } from "./audit-prompt";

export function AuditDetail({ audit }: { audit: FullAudit }) {
  const { isPm } = useRole();
  const router = useRouter();
  const approved = audit.stage === "APPROVED";
  const editable = isPm && !approved;
  const [editing, setEditing] = useState(false);

  const sum = summarize(audit.marks);
  const comingSoonOk = comingSoonVerified(audit.comingSoon);
  const stage = deriveStage(audit);
  const lastChangeRequest = audit.events.find((e) => e.type === "CHANGES_REQUESTED") ?? null;

  const steps = [
    {
      ...PROCESS_STEPS[0],
      state: sum.stage1Done ? "done" : "active",
      status: `${sum.marked}/${sum.total} lines marked · ${sum.cardsMarked}/12 cards`,
    },
    {
      ...PROCESS_STEPS[1],
      state: !sum.stage1Done ? "todo" : sum.stage2Done && !audit.changesRequested ? "done" : "active",
      status: sum.stage1Done
        ? `${sum.firstPassFailed} failed in stage 1 · ${sum.fixed} fixed · ${sum.openFailures} open`
        : "Opens when every line is marked",
    },
    {
      ...PROCESS_STEPS[2],
      state: approved ? "done" : stage === "READY_FOR_BREE" ? "active" : "todo",
      status: approved ? "Approved" : stage === "READY_FOR_BREE" ? "Waiting for Bree" : comingSoonOk ? "After stage 2" : "Needs verified coming-soon reasons",
    },
  ];

  return (
    <div className="detail" data-testid="audit-detail" data-stage={stage}>
      <div className="crumbs muted">
        <Link href={approved ? "/history" : "/"}>{approved ? "History" : "Board"}</Link>
        <span>/</span>
        <span>{audit.siteName}</span>
      </div>

      <div className="detail-head">
        <div className="detail-title">
          <h1>{audit.siteName}</h1>
          <span className={`stage-pill stage-${stage.toLowerCase()}`} data-testid="stage-pill">
            {STAGE_LABEL[stage]}
          </span>
        </div>
        <div className="btn-row">
          <AuditPromptButton siteName={audit.siteName} url={audit.url} />
          {editable && !editing && (
            <button className="btn" onClick={() => setEditing(true)}>
              Edit details
            </button>
          )}
        </div>
      </div>

      {editing ? (
        <DetailsForm audit={audit} onDone={() => setEditing(false)} onDeleted={() => router.push("/")} />
      ) : (
        <div className="meta">
          <div>
            <span className="muted">URL</span>
            <a href={hrefOf(audit.url)} target="_blank" rel="noreferrer" className="mono">
              {hostOf(audit.url)} ↗
            </a>
          </div>
          <div>
            <span className="muted">Audit date</span>
            <span>{formatDate(audit.auditDate)}</span>
          </div>
          <div>
            <span className="muted">Guide lines</span>
            <span className="mono" data-testid="complete-count">
              {sum.marked}/{sum.total}
            </span>
          </div>
          {audit.submittedAt && (
            <div>
              <span className="muted">Submitted to Bree</span>
              <span>{formatDateTime(audit.submittedAt)}</span>
            </div>
          )}
        </div>
      )}

      <ol className="stepper" data-testid="stages">
        {steps.map((s) => (
          <li key={s.code} className={`step ${s.state}`} data-testid={`stage-${s.code}`} data-state={s.state}>
            <span className="step-code mono">{s.code}</span>
            <div>
              <div className="step-title">{s.title}</div>
              <div className="step-detail small">{s.detail}</div>
              <div className="step-status small mono">{s.status}</div>
            </div>
          </li>
        ))}
      </ol>

      <div className="detail-grid">
        <div className="detail-main">
          <div className="checks-head">
            <span>{GUIDE.title}: required audit checks</span>
            <span className="small">✓ done · ✗ failed. {GUIDE.checksRule}</span>
          </div>
          <GuideTracker
            auditId={audit.id}
            marks={audit.marks}
            editable={editable}
            stage1Done={sum.stage1Done}
            comingSoon={<ComingSoonSection auditId={audit.id} items={audit.comingSoon} editable={editable} />}
          />
        </div>

        <aside className="detail-side">
          <section>
            <h2>
              <span className="mono">03</span> Bree sign-off
            </h2>
            <SignoffPanel
              auditId={audit.id}
              stage={stage}
              changesRequested={audit.changesRequested}
              stage1Done={sum.stage1Done}
              stage2Done={sum.stage2Done}
              marked={sum.marked}
              total={sum.total}
              openFailures={sum.openFailures}
              comingSoonOk={comingSoonOk}
              approvedBy={audit.approvedBy}
              approvedAt={audit.approvedAt}
              approvalComment={audit.approvalComment}
              lastChangeRequest={lastChangeRequest}
            />
          </section>
          <section>
            <h2>Activity</h2>
            <div className="side-panel">
              <Activity events={audit.events} />
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

function DetailsForm({ audit, onDone, onDeleted }: { audit: FullAudit; onDone: () => void; onDeleted: () => void }) {
  const { pending, error, run } = useAction();
  const [form, setForm] = useState({
    siteName: audit.siteName,
    url: audit.url,
    auditDate: toDateInput(audit.auditDate),
  });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <form
      className="side-panel form-grid details-form"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateAuditDetails(audit.id, form), onDone);
      }}
    >
      <label>
        <span>Client</span>
        <input className="input" value={form.siteName} onChange={set("siteName")} />
      </label>
      <label className="span-2">
        <span>URL</span>
        <input className="input" value={form.url} onChange={set("url")} />
      </label>
      <label>
        <span>Audit date</span>
        <input className="input" type="date" value={form.auditDate} onChange={set("auditDate")} />
      </label>
      {error && <div className="error span-2">{error}</div>}
      <div className="btn-row span-2 spread">
        <button
          type="button"
          className="btn btn-ghost-danger"
          onClick={() => {
            if (confirm(`Delete the audit for ${audit.siteName}? This cannot be undone.`)) {
              run(() => deleteAudit(audit.id), onDeleted);
            }
          }}
        >
          Delete audit
        </button>
        <div className="btn-row">
          <button type="button" className="btn" onClick={onDone}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={pending}>
            Save
          </button>
        </div>
      </div>
    </form>
  );
}
