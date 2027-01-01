import { z } from "zod";

// Text the owner writes for the public profile page. It is always shown as plain
// text, so HTML is harmless and kept.

// Control characters (PostgreSQL cannot store NUL), line and paragraph separators,
// half surrogate pairs, and the characters that reorder the text around them,
// which can make a title display as something else. The plain left-to-right and
// right-to-left marks stay allowed: Arabic and Hebrew text uses them.
const UNSAFE = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u202a-\u202e\u2066-\u2069]/u;
// A letter, digit, punctuation mark or symbol that is not drawn as blank.
const VISIBLE = /(?![\p{Default_Ignorable_Code_Point}\u2800])[\p{L}\p{N}\p{P}\p{S}]/u;

// One line of text, trimmed. Messages never include the submitted value.
export function singleLineText(label: string, maxLength: number) {
  return z
    .string({ error: `${label} must be text` })
    .trim()
    .max(maxLength, { error: `${label} must be at most ${maxLength} characters`, abort: true })
    .refine((value) => !UNSAFE.test(value), {
      error: `${label} must not contain line breaks, control characters or text-direction characters`,
      abort: true,
    })
    .refine((value) => VISIBLE.test(value), { error: `${label} must have at least one visible character` });
}

// singleLineText for the display name. It checks the characters before trimming,
// because trimming would silently remove a tab or line break at either end.
export function strictSingleLineText(label: string, maxLength: number) {
  return z
    .string({ error: `${label} must be text` })
    .refine((value) => !UNSAFE.test(value), {
      error: `${label} must not contain line breaks, control characters or text-direction characters`,
    })
    .pipe(singleLineText(label, maxLength));
}

// Text with line breaks, stored with LF only, then trimmed. Everything else that
// strictSingleLineText refuses is refused here too, tabs included. The characters
// are checked before trimming here as well.
export function multiLineText(label: string, maxLength: number) {
  return z
    .string({ error: `${label} must be text` })
    .overwrite((value) => value.replace(/\r\n?/g, "\n"))
    .refine((value) => !UNSAFE.test(value.replaceAll("\n", "")), {
      error: `${label} must not contain tabs, control characters or text-direction characters`,
      abort: true,
    })
    .trim()
    .max(maxLength, { error: `${label} must be at most ${maxLength} characters`, abort: true })
    .refine((value) => VISIBLE.test(value), { error: `${label} must have at least one visible character` });
}
