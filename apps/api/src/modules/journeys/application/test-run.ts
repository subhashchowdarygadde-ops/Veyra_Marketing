import { EmailDocument } from "@veyra-marketing/content-model";
import { personalizationContext } from "@veyra-marketing/content-model/render";
import type { TenantContext } from "../../../shared/context.js";
import type { Tx } from "../../../shared/db.js";
import { AppError } from "../../../shared/errors.js";
import { newId } from "../../../shared/ids.js";
import { durationText, type Definition, type Node } from "../domain/definition.js";
import { evaluate, type ContactFacts } from "../domain/evaluate.js";
import { FactsLoader } from "./engine.js";
import type { JourneyPorts } from "./ports.js";

const MAX_TEST_STEPS = 200;

export interface TestStep {
  node_id: string;
  node_type: string;
  outcome: "done" | "skipped" | "goal" | "exited" | "failed";
  reason: string;
}

export interface TestEmail {
  node_id: string;
  sender_identity_id: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * A test run of a draft for one contact (JRN-09). Nothing is changed: tags, lists and fields change
 * only in the test's copy of the contact, waits are skipped, and for "wait for an event" the test
 * follows the path the person chose. Each email is rendered with the contact's data so it can be
 * sent to the tester's own address, never to the contact.
 */
export async function simulate(
  tx: Tx,
  ctx: TenantContext,
  ports: JourneyPorts,
  j: { id: string; brand_id: string },
  d: Definition,
  contactId: string,
  events: "happen" | "time_out",
): Promise<{ steps: TestStep[]; outcome: string; emails: TestEmail[] }> {
  const loader = new FactsLoader(tx, ctx.orgId, { id: newId(), contact_id: contactId }, ports);
  const base = await loader.all();
  const facts: ContactFacts = {
    ...base,
    fields: { ...base.fields },
    tags: new Set(base.tags),
    lists: new Set(base.lists),
    segments: new Set(base.segments),
    emails: new Map(),
  };
  const tags = facts.tags as Set<string>;
  const lists = facts.lists as Set<string>;
  const emailsSeen = facts.emails as Map<string, { opened: boolean; clicked: boolean }>;
  const contact = await tx
    .selectFrom("contacts")
    .select([
      "id",
      "primary_email",
      "first_name",
      "last_name",
      "primary_phone",
      "company_name",
      "job_title",
      "city",
      "region",
      "country",
      "attributes",
    ])
    .where("id", "=", contactId)
    .executeTakeFirstOrThrow();
  const byId = new Map(d.nodes.map((n) => [n.id, n]));
  const steps: TestStep[] = [];
  const emails: TestEmail[] = [];
  const step = (n: Node | { id: string; type: string }, outcome: TestStep["outcome"], reason: string) =>
    steps.push({ node_id: n.id, node_type: n.type, outcome, reason });

  let current = d.start;
  for (let i = 0; i < MAX_TEST_STEPS; i++) {
    const at = { id: current ?? "end", type: "goal" };
    if (d.goal && evaluate(d.goal, facts)) {
      step(at, "goal", "Met the goal");
      return { steps, outcome: "goal_reached", emails };
    }
    if (d.exit_when && evaluate(d.exit_when, facts)) {
      step({ ...at, type: "exit_when" }, "exited", "Met the exit condition");
      return { steps, outcome: "exited", emails };
    }
    if (current === null) return { steps, outcome: "completed", emails };
    const n = byId.get(current);
    if (!n) {
      step({ id: current, type: "unknown" }, "failed", "This step does not exist");
      return { steps, outcome: "failed", emails };
    }
    let next: string | null = null;
    switch (n.type) {
      case "send_email": {
        next = n.next;
        const ineligible = (await ports.eligibility(tx, ctx.orgId, [contact])).get(contact.id);
        const t = await tx
          .selectFrom("email_templates")
          .select(["subject", "preheader", "document"])
          .where("id", "=", n.template_id)
          .executeTakeFirst();
        if (!t) {
          step(n, "failed", "The template is missing");
          return { steps, outcome: "failed", emails };
        }
        const prepared = await ports.prepare(tx, j.brand_id, {
          subject: t.subject,
          preheader: t.preheader,
          document: EmailDocument.parse(t.document),
        });
        if (!prepared.render) {
          step(n, "failed", "The template has issues to fix");
          return { steps, outcome: "failed", emails };
        }
        const links = ports.links(ctx.orgId, contact.id, j.brand_id, j.id);
        const rendered = await prepared.render(
          personalizationContext({
            contact: {
              first_name: facts.fields.first_name ?? contact.first_name,
              last_name: facts.fields.last_name ?? contact.last_name,
              email: contact.primary_email,
              phone: contact.primary_phone,
              company_name: facts.fields.company_name ?? contact.company_name,
              job_title: facts.fields.job_title ?? contact.job_title,
              city: facts.fields.city ?? contact.city,
              region: facts.fields.region ?? contact.region,
              country: facts.fields.country ?? contact.country,
              attributes: contact.attributes ?? {},
            },
            organization_name: prepared.names.organization,
            brand_name: prepared.names.brand,
            unsubscribe_url: links.unsubscribe_url,
            preferences_url: links.preferences_url,
          }),
        );
        if (ineligible) step(n, "skipped", `Would be skipped: ${ineligible}`);
        else {
          emails.push({ node_id: n.id, sender_identity_id: n.sender_identity_id, ...rendered });
          emailsSeen.set(n.id, { opened: events === "happen", clicked: events === "happen" });
          step(n, "done", `Would send "${rendered.subject}"`);
        }
        break;
      }
      case "add_tag":
        tags.add(n.tag_id);
        step(n, "done", "Would add the tag");
        next = n.next;
        break;
      case "remove_tag":
        tags.delete(n.tag_id);
        step(n, "done", "Would remove the tag");
        next = n.next;
        break;
      case "add_to_list":
        lists.add(n.list_id);
        step(n, "done", "Would add to the list");
        next = n.next;
        break;
      case "remove_from_list":
        lists.delete(n.list_id);
        step(n, "done", "Would remove from the list");
        next = n.next;
        break;
      case "set_lifecycle_stage":
        facts.lifecycle_stage = n.stage;
        step(n, "done", `Would set the lifecycle stage to ${n.stage}`);
        next = n.next;
        break;
      case "update_field":
        facts.fields[n.field] = n.value;
        step(n, "done", `Would set ${n.field} to ${n.value ? `"${n.value}"` : "nothing"}`);
        next = n.next;
        break;
      case "notify": {
        const to = await ports.recipients(tx, j.brand_id, n.member_ids);
        step(
          n,
          to.length ? "done" : "skipped",
          to.length
            ? `Would notify ${to.map((r) => r.name || r.email).join(", ")}: "${n.subject}"`
            : "Nobody to notify: the people named no longer have access",
        );
        next = n.next;
        break;
      }
      case "wait":
        step(n, "done", `Would wait ${durationText(n.duration)} (not in a test)`);
        next = n.next;
        break;
      case "wait_until":
        step(n, "done", `Would wait until ${n.time} (not in a test)`);
        next = n.next;
        break;
      case "wait_for_event":
        next = events === "happen" ? n.next : n.timeout_next;
        step(
          n,
          "done",
          events === "happen"
            ? "The event happens (as chosen for the test)"
            : "Times out (as chosen for the test)",
        );
        break;
      case "condition": {
        const yes = evaluate(n.condition, facts);
        next = yes ? n.yes : n.no;
        step(n, "done", yes ? "Yes" : "No");
        break;
      }
      case "split": {
        const b = n.branches.find((x) => evaluate(x.condition, facts));
        next = b ? b.next : n.else_next;
        step(n, "done", b ? `Branch: ${b.label}` : "No branch matched");
        break;
      }
      case "exit":
        step(n, "exited", "Reached an exit step");
        return { steps, outcome: "exited", emails };
    }
    current = next;
  }
  throw new AppError("validation_failed", "The test stopped after 200 steps");
}
