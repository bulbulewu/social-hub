// Template gallery (Phase 6): 12 JSON templates in templates/*.json.
// Each template is a full Design (see design.ts) and loads straight
// into the editor. Validation runs on load so a broken template can
// never crash the editor.
import { validateDesign, newLayerId, type Design } from "./design.js";
import saleAnnouncement from "../templates/sale-announcement.json";
import quoteOfTheDay from "../templates/quote-of-the-day.json";
import newProduct from "../templates/new-product.json";
import eventInvite from "../templates/event-invite.json";
import quickTip from "../templates/quick-tip.json";
import testimonial from "../templates/testimonial.json";
import holidayGreeting from "../templates/holiday-greeting.json";
import foodPromo from "../templates/food-promo.json";
import fitnessChallenge from "../templates/fitness-challenge.json";
import bookPick from "../templates/book-pick.json";
import hiring from "../templates/hiring.json";
import thankYou from "../templates/thank-you.json";

export interface TemplateMeta {
  id: string;
  name: string;
  nameEn: string;
  preset: Design["preset"];
}

const RAW_TEMPLATES: unknown[] = [
  saleAnnouncement,
  quoteOfTheDay,
  newProduct,
  eventInvite,
  quickTip,
  testimonial,
  holidayGreeting,
  foodPromo,
  fitnessChallenge,
  bookPick,
  hiring,
  thankYou,
];

/** A template file: a Design plus its English display name. */
export type TemplateDoc = Design & { nameEn: string };

function asDesign(raw: unknown): TemplateDoc {
  const check = validateDesign(raw);
  if (!check.ok) {
    throw new Error(`Invalid template: ${check.errors.join("; ")}`);
  }
  return raw as TemplateDoc;
}

/** All 12 templates, validated once at import. */
export const TEMPLATES: TemplateDoc[] = RAW_TEMPLATES.map(asDesign);

export function listTemplates(): TemplateMeta[] {
  return TEMPLATES.map((t) => ({ id: t.id, name: t.name, nameEn: t.nameEn, preset: t.preset }));
}

/** Deep copy of a template, ready to edit (ids get a fresh design id). */
export function loadTemplate(id: string): Design {
  const found = TEMPLATES.find((t) => t.id === id);
  if (!found) throw new Error(`Unknown template: ${id}`);
  const copy = JSON.parse(JSON.stringify(found)) as Design;
  copy.id = newLayerId("design");
  return copy;
}

/** Validate an arbitrary template-shaped object (used by tests). */
export function validateTemplate(value: unknown): { ok: boolean; errors: string[] } {
  return validateDesign(value);
}
