'use client';

import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import Link from "next/link";
import { t } from "@/lib/i18n";
import { useLocalStorage } from "@/lib/useLocalStorage";
import MarkdownPreview from "@/components/MarkdownPreview";
import { isValidStellarAddress } from "@/lib/validators";
import { getProposalTemplates, type ProposalTemplate } from "@/lib/proposal-templates";
import { useWallet } from "@/components/WalletProvider";
import { getWalletAdapter } from "@/lib/wallets";
import { createQuorumClient, USE_FIXTURE } from "@/lib/config";
import { formatLedgerDuration } from "@/lib/time";
import { formatProposalSubmissionError, submitProposal, submitSignedProposal, type ProposalType } from "@/lib/createProposal";
import { PROPOSAL_LIMITS, utf8ByteLength, validateProposalText } from "@/lib/proposal-limits";

const TEMPLATES = getProposalTemplates();
const CATEGORIES = ["financial", "technical", "treasury", "governance", "security", "community", "protocol"].map(key => t("create.categories." + key));
const QUORUM = t("create.quorumValue");
type Step = "edit" | "review" | "submitted";
interface FormState { title: string; category: string; description: string; proposalType: ProposalType; cosponsors: string; metadataUri: string; contractAddress: string; functionName: string; actionDescription: string }

const EMPTY_FORM: FormState = { title: "", category: t("create.categories.governance"), description: "", proposalType: "standard", cosponsors: "", metadataUri: "", contractAddress: "", functionName: "", actionDescription: "" };
const DRAFT_KEY = "proposal-draft";
const parseCosponsors = (value: string): string[] => value.split(/[\s,]+/).map(item => item.trim()).filter(Boolean);

export default function CreatePage() {
  const { address, activeWalletId } = useWallet();
  const { value: savedDraft, setValue: saveDraft, removeValue: clearDraft, isLoaded } = useLocalStorage<FormState>(DRAFT_KEY, EMPTY_FORM);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [step, setStep] = useState<Step>("edit");
  const [votingWindow, setVotingWindow] = useState("Loading governance configuration…");
  useEffect(() => {
    if (USE_FIXTURE) { void Promise.resolve().then(() => setVotingWindow("Unavailable in fixture mode")); return; }
    createQuorumClient().then(client => client.getConfig())
      .then(config => setVotingWindow(formatLedgerDuration(config.votingPeriod)))
      .catch(() => setVotingWindow("Unable to load voting window"));
  }, []);
  const [showDraftRestore, setShowDraftRestore] = useState(false);
  const [previewTab, setPreviewTab] = useState<"edit" | "preview">("edit");
  const [cosponsorsError, setCosponsorsError] = useState<string | null>(null);
  const [contractAddressError, setContractAddressError] = useState<string | null>(null);
  const [cosignXdr, setCosignXdr] = useState<string | null>(null);
  const [cosignBaseCount, setCosignBaseCount] = useState<bigint | null>(null);
  const [cosignedXdr, setCosignedXdr] = useState("");
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);
  const [createdProposalId, setCreatedProposalId] = useState<bigint | null>(null);
  const debounceTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (!isLoaded) return;
    if (savedDraft.title || savedDraft.description) {
      setShowDraftRestore(true);
      // Drafts saved before #637 have no type or co-sponsor fields.
      setForm({ ...EMPTY_FORM, ...savedDraft });
    } else {
      setForm(EMPTY_FORM);
    }
  }, [isLoaded, savedDraft]);

  const set = (key: keyof FormState) => (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const newForm = { ...form, [key]: event.target.value };
    setForm(newForm);
    if (key === "cosponsors") setCosponsorsError(null);

    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
    }
    debounceTimeoutRef.current = setTimeout(() => {
      saveDraft(newForm);
    }, 1000);
  };

  const handleRestoreDraft = () => {
    setShowDraftRestore(false);
  };

  const handleDiscardDraft = () => {
    clearDraft();
    setForm(EMPTY_FORM);
    setShowDraftRestore(false);
  };

  const validateContractAddress = () => {
    const value = form.contractAddress.trim();
    const valid = !value || isValidStellarAddress(value);
    setContractAddressError(valid ? null : "Invalid Stellar contract address");
    return valid;
  };

  const cosponsorList = parseCosponsors(form.cosponsors);
  const isCosponsored = form.proposalType === "cosponsored";

  const validateCosponsors = () => {
    if (form.proposalType !== "cosponsored") return true;
    let error: string | null = null;
    if (cosponsorList.length === 0) error = t("create.cosponsorsRequired");
    const invalid = cosponsorList.find(entry => !isValidStellarAddress(entry) || !entry.startsWith("G"));
    if (!error && invalid) error = t("create.cosponsorInvalid", { address: invalid });
    if (!error && address && cosponsorList.includes(address)) error = t("create.cosponsorIsProposer");
    setCosponsorsError(error);
    return error === null;
  };

  const draft = () => ({
    title: form.title,
    description: form.description,
    category: form.category,
    proposalType: form.proposalType,
    cosponsors: form.proposalType === "cosponsored" ? cosponsorList : undefined,
  });

  const resetCosign = () => {
    setCosignXdr(null);
    setCosignBaseCount(null);
    setCosignedXdr("");
    setCopied(false);
  };

  // A template replaces the pending debounced save, which would otherwise write
  // the pre-template form back over the template a second later.
  const applyTemplate = (template: ProposalTemplate) => {
    if (template.category === null || template.description === null) return;
    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
    }
    const newForm = { ...form, category: template.category, description: template.description, proposalType: template.proposalType ?? form.proposalType };
    setForm(newForm);
    saveDraft(newForm);
  };

  const finishSubmission = (id: bigint) => {
    setCreatedProposalId(id);
    clearDraft();
    resetCosign();
    setStep("submitted");
  };

  const requireWallet = () => {
    if (!address || !activeWalletId) {
      setSubmissionError(t("create.connectBeforeSubmit"));
      return null;
    }
    const wallet = getWalletAdapter(activeWalletId);
    if (!wallet) {
      setSubmissionError(t("create.walletUnavailable"));
      return null;
    }
    if (USE_FIXTURE) {
      setSubmissionError(t("create.networkUnavailable"));
      return null;
    }
    return { proposer: address, wallet };
  };

  // Co-sponsored proposals (#637): every co-sponsor authorizes the same
  // transaction, so it is built here and exported. The proposer signs the
  // envelope last, after the co-sponsors' authorizations are in place.
  const handleBuildCosign = async () => {
    const ready = requireWallet();
    if (!ready) return;
    setSubmitting(true);
    setSubmissionError(null);
    try {
      const client = await createQuorumClient();
      const previousCount = await client.getProposalCount();
      const xdr = await buildProposalTransaction(client, ready.proposer, draft());
      setCosignBaseCount(previousCount);
      setCosignXdr(xdr);
      setCosignedXdr("");
    } catch (cause) {
      setSubmissionError(formatProposalSubmissionError(cause));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitCosigned = async () => {
    const ready = requireWallet();
    if (!ready || cosignBaseCount === null) return;
    setSubmitting(true);
    setSubmissionError(null);
    try {
      const client = await createQuorumClient();
      const signed = await ready.wallet.signTransaction(cosignedXdr.trim());
      const result = await submitSignedProposal(client, ready.proposer, draft(), signed, cosignBaseCount);
      finishSubmission(result.id);
    } catch (cause) {
      setSubmissionError(formatProposalSubmissionError(cause));
    } finally {
      setSubmitting(false);
    }
  };

  const copyCosignXdr = async () => {
    if (!cosignXdr) return;
    try {
      await navigator.clipboard.writeText(cosignXdr);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const handleSubmit = async () => {
    if (!address || !activeWalletId) {
      setSubmissionError(t("create.connectBeforeSubmit"));
      return;
    }
    const wallet = getWalletAdapter(activeWalletId);
    if (!wallet) {
      setSubmissionError(t("create.walletUnavailable"));
      return;
    }
    if (USE_FIXTURE) {
      setSubmissionError(t("create.networkUnavailable"));
      return;
    }
    setSubmitting(true);
    setSubmissionError(null);
    try {
      const client = await createQuorumClient();
      const result = await submitProposal(client, wallet, address, draft());
      finishSubmission(result.id);
    } catch (cause) {
      setSubmissionError(formatProposalSubmissionError(cause));
    } finally {
      setSubmitting(false);
    }
  };

  const inputClass = "w-full bg-[#0a0f18] border border-[#1a2535] rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-600 focus:outline-none focus:border-blue-600 transition-colors";
  const hasAction = form.actionDescription || form.contractAddress || form.functionName;
  // Issue #639: the contract counts UTF-8 bytes, so the counters do too.
  const titleBytes = utf8ByteLength(form.title);
  const descriptionBytes = utf8ByteLength(form.description);
  const textErrors = validateProposalText(form.title, form.description);
  const titleTooLong = textErrors.includes("titleTooLong");
  const descriptionTooLong = textErrors.includes("descriptionTooLong");
  const titleEmpty = form.title.length > 0 && textErrors.includes("emptyTitle");
  // An empty title is left to the input's `required` check; a blank one, or text
  // over a limit, disables Review so the proposer never signs a doomed call.
  const textBlocked = titleTooLong || descriptionTooLong || titleEmpty;
  const counterClass = (over: boolean) => `mt-1.5 text-xs ${over ? "text-red-400" : "text-slate-500"}`;

  if (!isLoaded) {
    return <div className="max-w-2xl mx-auto px-4 sm:px-6 py-8 sm:py-12" />;
  }

  return <div className="max-w-2xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
    <h1 className="text-3xl font-bold text-white mb-2">{t("create.title")}</h1>
    <p className="text-slate-400 mb-8">{t("create.intro")}</p>

    {showDraftRestore && (
      <div className="mb-6 p-4 rounded-lg bg-blue-900/20 border border-blue-800 flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-blue-300 font-medium">{t("create.draftFound")}</p>
          <p className="text-xs text-blue-200">{t("create.restoreDraft")}</p>
        </div>
        <div className="flex gap-2">
          <button onClick={handleRestoreDraft} className="px-3 py-1.5 bg-blue-700 hover:bg-blue-600 text-white rounded text-sm font-medium">{t("create.restore")}</button>
          <button onClick={handleDiscardDraft} className="px-3 py-1.5 border border-blue-700 text-blue-300 hover:bg-blue-900/20 rounded text-sm font-medium">{t("create.discard")}</button>
        </div>
      </div>
    )}

    {step === "submitted" ? <div className="p-8 rounded-xl bg-[#0d1520] border border-emerald-800/50 text-center">
      <div className="text-4xl mb-3">✓</div><h2 className="text-xl font-bold text-emerald-400 mb-2">{t("create.submitted")}</h2>
      <p className="text-slate-400 mb-4">{t("create.confirmed", { proposalId: String(createdProposalId) })}</p>
      {createdProposalId !== null && <Link href={`/proposals/QIP-${String(createdProposalId).padStart(3, "0")}`} className="text-sm text-blue-400 hover:text-blue-300">{t("create.viewProposal")}</Link>}
      <button onClick={() => { setStep("edit"); setForm(EMPTY_FORM); }} className="mt-6 px-6 py-2 bg-blue-700 hover:bg-blue-600 text-white rounded-lg text-sm font-medium">{t("create.another")}</button>
    </div> : step === "review" ? <section aria-labelledby="review-heading" className="flex flex-col gap-6">
      <div><h2 id="review-heading" className="text-2xl font-bold text-white mb-2">{t("create.review")}</h2><p className="text-slate-400">{t("create.reviewHelp")}</p></div>
      <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535]">
        <div className="flex items-center gap-2 mb-4"><span className="text-xs px-2 py-0.5 rounded-full bg-[#162032] text-slate-400 border border-[#1e2d40]">{form.category}</span><span className="text-xs px-2 py-0.5 rounded-full bg-[#162032] text-blue-300 border border-[#1e2d40]">{t("create.types." + form.proposalType)}</span><span className="text-xs text-slate-500">{t("create.ready")}</span></div>
        <h1 className="text-3xl font-bold text-white mb-4">{form.title}</h1><h3 className="font-semibold text-white mb-3">{t("common.description")}</h3>
        <MarkdownPreview content={form.description} />
      </div>
      <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535]"><h3 className="font-semibold text-white mb-2">{t("create.proposalType")}: {t("create.types." + form.proposalType)}</h3><p className="text-sm text-slate-400">{t("create.types." + form.proposalType + "Help")}</p>
        {isCosponsored && <ul className="mt-3 font-mono text-xs text-slate-400 break-all flex flex-col gap-1">{cosponsorList.map(cosponsor => <li key={cosponsor}>{cosponsor}</li>)}</ul>}
      </div>
      <dl className="grid sm:grid-cols-2 gap-4 p-5 rounded-xl bg-[#0d1520] border border-blue-800/40">
        <div><dt className="text-xs uppercase tracking-wider text-slate-500 mb-1">{t("create.votingWindow")}</dt><dd className="font-semibold text-white">{votingWindow}</dd></div>
        <div><dt className="text-xs uppercase tracking-wider text-slate-500 mb-1">{t("create.quorumRequired")}</dt><dd className="font-semibold text-white">{QUORUM}</dd></div>
      </dl>
      {!address && <p role="status" className="text-sm text-amber-300">{t("create.connectBeforeSubmit")}</p>}
      {USE_FIXTURE && <p role="status" className="text-sm text-amber-300">{t("create.networkUnavailable")}</p>}
      {submissionError && <p role="alert" className="rounded-lg border border-red-900 bg-red-950/30 p-3 text-sm text-red-300">{submissionError}</p>}
      {isCosponsored && <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535] flex flex-col gap-3">
        <h3 className="font-semibold text-white">{t("create.cosignTitle")}</h3>
        <ol className="text-sm text-slate-400 flex flex-col gap-1"><li>{t("create.cosignStepBuild")}</li><li>{t("create.cosignStepCollect")}</li><li>{t("create.cosignStepSubmit")}</li></ol>
        <button type="button" onClick={() => void handleBuildCosign()} disabled={!address || submitting || USE_FIXTURE} className="self-start px-4 py-2 border border-blue-700 text-blue-300 rounded-lg text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50">{submitting && !cosignXdr ? t("create.building") : t("create.buildXdr")}</button>
        {cosignXdr && <>
          <label htmlFor="cosign-xdr" className="text-sm text-slate-400">{t("create.unsignedXdr")}</label>
          <textarea id="cosign-xdr" readOnly value={cosignXdr} rows={4} className={`${inputClass} font-mono text-xs resize-none`} />
          <button type="button" onClick={() => void copyCosignXdr()} className="self-start text-xs text-blue-400 hover:text-blue-300">{copied ? t("create.copied") : t("create.copyXdr")}</button>
          <label htmlFor="cosigned-xdr" className="text-sm text-slate-400">{t("create.cosignedXdr")}</label>
          <textarea id="cosigned-xdr" value={cosignedXdr} onChange={event => setCosignedXdr(event.target.value)} rows={4} placeholder={t("create.cosignedPlaceholder")} className={`${inputClass} font-mono text-xs resize-none`} />
        </>}
      </div>}
      <div className="flex flex-col-reverse sm:flex-row gap-3"><button type="button" onClick={() => { resetCosign(); setStep("edit"); }} disabled={submitting} className="flex-1 py-3 border border-[#1a2535] text-slate-300 rounded-lg font-semibold disabled:opacity-60">{t("create.edit")}</button>{isCosponsored
        ? <button type="button" onClick={() => void handleSubmitCosigned()} disabled={!address || submitting || USE_FIXTURE || !cosignXdr || !cosignedXdr.trim()} className="flex-1 py-3 bg-blue-600 text-white rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-50">{submitting && cosignXdr ? t("create.submitting") : t("create.sign")}</button>
        : <button type="button" onClick={() => void handleSubmit()} disabled={!address || submitting || USE_FIXTURE} className="flex-1 py-3 bg-blue-600 text-white rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-50">{submitting ? t("create.submitting") : t("create.sign")}</button>}</div>
      <p className="text-xs text-slate-500 text-center">{t("create.fee")}</p>
    </section> : <form onSubmit={event => { event.preventDefault(); if (validateContractAddress() && textErrors.length === 0) setStep("review"); }} className="flex flex-col gap-6">
      {!form.description && (
        <fieldset className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535] flex flex-col gap-3">
          <legend className="font-semibold text-white mb-1">{t("templates.label")}</legend>
          <div className="flex flex-wrap gap-2">
            {TEMPLATES.map(template => (
              <button
                key={template.id}
                type="button"
                onClick={() => applyTemplate(template)}
                className="px-3 py-1.5 border border-[#1a2535] hover:border-blue-700 text-slate-300 rounded-lg text-sm transition-colors"
              >
                {template.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-slate-500">{t("templates.hint")}</p>
        </fieldset>
      )}
      <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535] flex flex-col gap-5">
        <h2 className="font-semibold text-white">{t("create.details")}</h2>
        <div><label htmlFor="proposal-title" className="text-sm text-slate-400 mb-1.5 block">{t("create.titleLabel")}</label><input id="proposal-title" required value={form.title} onChange={set("title")} placeholder={t("create.titlePlaceholder")} aria-invalid={titleTooLong || titleEmpty} aria-describedby="proposal-title-bytes" className={`${inputClass} ${titleTooLong || titleEmpty ? "border-red-600 focus:border-red-500" : ""}`} />
          <p id="proposal-title-bytes" aria-live="polite" className={counterClass(titleTooLong || titleEmpty)}>
            {titleEmpty ? t("create.titleEmpty") : titleTooLong ? t("create.titleTooLong", { max: String(PROPOSAL_LIMITS.titleMaxBytes) }) : t("create.byteCount", { count: String(titleBytes), max: String(PROPOSAL_LIMITS.titleMaxBytes) })}
          </p>
        </div>
        <div><label htmlFor="proposal-category" className="text-sm text-slate-400 mb-1.5 block">{t("create.category")}</label><select id="proposal-category" value={form.category} onChange={set("category")} className={inputClass}>{CATEGORIES.map(category => <option key={category}>{category}</option>)}</select></div>
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <label htmlFor="proposal-description" className="text-sm text-slate-400">{t("create.descriptionLabel")}</label>
            <div className="ml-auto flex gap-2">
              <button
                type="button"
                onClick={() => setPreviewTab("edit")}
                className={`text-xs px-2 py-1 rounded ${previewTab === "edit" ? "bg-blue-700 text-white" : "text-slate-500 hover:text-slate-300"}`}
              >
                {t("create.edit")}
              </button>
              <button
                type="button"
                onClick={() => setPreviewTab("preview")}
                className={`text-xs px-2 py-1 rounded ${previewTab === "preview" ? "bg-blue-700 text-white" : "text-slate-500 hover:text-slate-300"}`}
              >
                {t("create.preview")}
              </button>
            </div>
          </div>
          {previewTab === "edit" ? (
            <textarea id="proposal-description" required value={form.description} onChange={set("description")} rows={6} placeholder={t("create.descriptionPlaceholder")} aria-invalid={descriptionTooLong} aria-describedby="proposal-description-bytes" className={`${inputClass} resize-none leading-relaxed ${descriptionTooLong ? "border-red-600 focus:border-red-500" : ""}`} />
          ) : (
            <div className={`${inputClass} min-h-[152px] p-3 bg-[#080c10] overflow-y-auto rounded`}>
              {form.description ? (
                <MarkdownPreview content={form.description} />
              ) : (
                <p className="text-slate-600">{t("create.noPreview")}</p>
              )}
            </div>
          )}
          <p id="proposal-description-bytes" aria-live="polite" className={counterClass(descriptionTooLong)}>
            {descriptionTooLong ? t("create.descriptionTooLong", { count: String(descriptionBytes), max: String(PROPOSAL_LIMITS.descriptionMaxBytes) }) : t("create.byteCount", { count: String(descriptionBytes), max: String(PROPOSAL_LIMITS.descriptionMaxBytes) })}
          </p>
        </div>
        <div><p className="text-sm text-slate-400 mb-1.5">{t("create.duration")}</p><p className="text-sm text-white">{votingWindow}</p><p className="text-xs text-slate-500">The governance contract sets this window for every proposal.</p></div>
        <div><label htmlFor="proposal-metadata" className="text-sm text-slate-400 mb-1.5 flex items-center gap-1 block">{t("create.metadataUri")}<span className="text-xs text-slate-500">{t("common.optional")}</span></label><input id="proposal-metadata" value={form.metadataUri} onChange={set("metadataUri")} placeholder="https://example.com/proposal.md or ipfs://..." className={inputClass} /></div>
      </div>
      <div className="p-5 rounded-xl bg-[#0d1520] border border-[#1a2535] flex flex-col gap-5">
        <div className="flex items-center gap-2"><Plus size={16} className="text-blue-400" /><h2 className="font-semibold text-white">{t("create.action")}</h2><span className="text-xs text-slate-500">{t("common.optional")}</span></div>
        <div><label htmlFor="action-description" className="text-sm text-slate-400 mb-1.5 block">{t("create.actionDescription")}</label><input id="action-description" value={form.actionDescription} onChange={set("actionDescription")} placeholder={t("create.actionPlaceholder")} className={inputClass} /></div>
        <div className="grid grid-cols-2 gap-4"><div><label htmlFor="contract-address" className="text-sm text-slate-400 mb-1.5 block">{t("create.contract")}</label><input id="contract-address" value={form.contractAddress} onChange={set("contractAddress")} onBlur={validateContractAddress} placeholder="CC..." aria-invalid={!!contractAddressError} aria-describedby={contractAddressError ? "contract-address-error" : undefined} className={`${inputClass} font-mono text-xs ${contractAddressError ? "border-red-600 focus:border-red-500" : ""}`} />{contractAddressError && <p id="contract-address-error" role="alert" className="mt-1.5 text-xs text-red-400">{contractAddressError}</p>}</div><div><label htmlFor="function-name" className="text-sm text-slate-400 mb-1.5 block">{t("create.function")}</label><input id="function-name" value={form.functionName} onChange={set("functionName")} placeholder="set_param" className={`${inputClass} font-mono text-xs`} /></div></div>
      </div>
      <div className="flex flex-col gap-3"><button type="submit" disabled={textBlocked} className="w-full py-3 bg-blue-600 text-white rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-50">{t("create.review")}</button><p className="text-xs text-slate-500 text-center">{t("create.reviewBefore")}</p></div>
    </form>}
  </div>;
}
