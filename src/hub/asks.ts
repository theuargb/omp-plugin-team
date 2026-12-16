import { cardContext, cardQuestion, choiceValue, fieldContexts, fieldQuestions, formContext, textValue } from "@oh-my-pi/pi-coding-agent/tools/html-form/data";
import { parseHtmlForm, spansText, type FormBlock, type HtmlForm } from "@oh-my-pi/pi-coding-agent/tools/html-form/parse";
import { z } from "zod";
import type { AskDecision, AskField, AskReply } from "../shared/protocol.ts";
import { HttpError } from "./errors.ts";

export const unavailable = () => new HttpError(409, "team: ask is no longer available");
const invalid = () => new HttpError(400, "team: invalid ask answer");
const invalidForm = () => new HttpError(400, "team: invalid ask form");
const index = z.int().nonnegative();
const decisionSchema: z.ZodType<AskDecision> = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("cancel") }),
  z.strictObject({ action: z.literal("submit"), inputs: z.array(z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("text"), text: z.string() }),
    z.strictObject({ kind: z.literal("card"), verdict: z.boolean().nullable(), note: z.string().optional() }),
    z.strictObject({ kind: z.literal("choice"), checked: z.array(index), other: z.string().optional(),
      notes: z.array(z.strictObject({ index, text: z.string() })).optional() }),
  ])) }),
]);

function parse(html: string) {
  let form: HtmlForm;
  try { form = parseHtmlForm(html); } catch { throw invalidForm(); }
  form.fields = form.fields.filter((f) => f.name);
  if (form.cards.length) {
    if (form.fields.length || form.cards.some((c) => !c.name) || new Set(form.cards.map((c) => c.name)).size !== form.cards.length) throw invalidForm();
  } else if (!form.fields.length) throw invalidForm();
  for (const section of form.sections) {
    if (section.fieldset && section.blocks.filter((b) => b.kind === "field" && b.field.name && b.field.kind === "choice" && !b.field.select && !b.field.multi && b.field.options.length === 1).length > 1) throw invalidForm();
  }
  return form;
}

function project(form: HtmlForm) {
  let hasMedia = false;
  const alt = (blocks: FormBlock[]) => blocks.flatMap((b) => {
    if (b.kind !== "image" && b.kind !== "svg") return [];
    hasMedia = true;
    return b.alt ? [b.alt] : [];
  });
  const media = form.sections.flatMap((s) => alt(s.blocks));
  const fields: AskField[] = [];
  if (form.cards.length) {
    const intro = [...formContext(form), ...media];
    for (const card of form.cards) {
      const question = cardQuestion(card);
      const context = [...(fields.length ? [] : intro), cardContext(card), ...alt(card.blocks).filter((t) => t !== question)].filter(Boolean).join("\n\n");
      fields.push({ kind: "card", question, context, yes: card.yes, no: card.no });
    }
  } else {
    const questions = fieldQuestions(form);
    const contexts = fieldContexts(form);
    for (const field of form.fields) {
      const question = questions.get(field) || field.name;
      const context = [contexts.get(field), ...(fields.length ? [] : media)].filter(Boolean).join("\n\n");
      if (field.kind === "text") {
        const { kind, type, value, placeholder, required, multiline } = field;
        fields.push({ kind, question, context, type, value, placeholder, required, multiline });
      } else {
        const { kind, multi, select, other, required } = field;
        const options = field.options.map((o) => ({ label: spansText(o.label) || o.value, disabled: o.disabled, checked: o.checked }));
        fields.push({ kind, question, context, multi, select, other, required, options });
      }
    }
  }
  return { fields, hasMedia };
}

function decode(form: HtmlForm, fields: AskField[], raw: unknown): AskReply {
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) throw invalid();
  if (parsed.data.action === "cancel") return parsed.data;
  const { inputs } = parsed.data;
  if (inputs.length !== fields.length) throw invalid();
  const result: Extract<AskReply, { action: "submit" }> = { action: "submit", data: Object.create(null) };
  for (const [name, value] of form.hidden) result.data[name] = value;
  for (const [i, input] of inputs.entries()) {
    const view = fields[i];
    const { question } = view;
    const field = form.fields[i];
    if (input.kind === "card" && view.kind === "card") {
      const { name } = form.cards[i];
      const { verdict, note } = input;
      if (verdict !== null) result.data[name] = verdict;
      const option = verdict === null ? "Skip" : verdict ? view.yes : view.no;
      if (note?.trim()) (result.notes ??= []).push({ name, question, option, value: verdict ?? undefined, text: note });
    } else if (input.kind === "text" && field?.kind === "text") {
      result.data[field.name] = textValue(field, input.text);
    } else if (input.kind === "choice" && field?.kind === "choice" && view.kind === "choice") {
      const checked = new Set(input.checked);
      if (checked.size !== input.checked.length || input.checked.some((n) => !field.options[n] || field.options[n].disabled)) throw invalid();
      if (!field.other && input.other !== undefined) throw invalid();
      if (!field.multi && (checked.size > 1 || (checked.size && input.other?.trim()))) throw invalid();
      const value = choiceValue(field, checked, input.other);
      if (value !== undefined) result.data[field.name] = value;
      for (const { index, text } of input.notes ?? []) {
        if (!checked.delete(index)) throw invalid(); // One note per selected option.
        if (text.trim()) (result.notes ??= []).push({ name: field.name, question, option: view.options[index].label, value: field.options[index].value, text });
      }
    } else throw invalid();
  }
  return result;
}

/** The socket receives a proposal; the owner's POST completes only once the extension wins the native dialog race. */
export class PendingAsk {
  readonly at = new Date().toISOString();
  readonly fields: AskField[];
  readonly hasMedia: boolean;
  private readonly form: HtmlForm;
  private readonly proposal = Promise.withResolvers<AskReply>();
  readonly reply = this.proposal.promise;
  private confirmation?: ReturnType<typeof Promise.withResolvers<boolean>>;
  private readonly disconnect = () => this.close(false);

  constructor(readonly id: string, html: string, private signal: AbortSignal, private remove: () => void) {
    this.form = parse(html);
    ({ fields: this.fields, hasMedia: this.hasMedia } = project(this.form));
    signal.addEventListener("abort", this.disconnect, { once: true });
  }

  async answer(raw: unknown) {
    if (this.confirmation) throw unavailable();
    const reply = decode(this.form, this.fields, raw);
    this.signal.removeEventListener("abort", this.disconnect);
    const confirmation = this.confirmation = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => confirmation.reject(new HttpError(504, "team: ask delivery unconfirmed; check the session")), 10000);
    this.proposal.resolve(reply);
    try {
      if (!(await confirmation.promise)) throw unavailable();
      return { detail: reply.action === "cancel" ? "Ask cancelled" : "Answer delivered" };
    } finally {
      clearTimeout(timer);
      this.remove();
    }
  }

  close(accepted: boolean) {
    this.signal.removeEventListener("abort", this.disconnect);
    if (this.confirmation) this.confirmation.resolve(accepted);
    else this.proposal.reject(unavailable());
    this.remove();
  }
}
