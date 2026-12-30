import { z } from "zod";
import { SHORT_CODE_PATTERN } from "../links/short-code.js";
import { RESERVED_SEGMENTS } from "../routes/reserved-paths.js";
import { multiLineText, strictSingleLineText } from "./profile-text.js";

// Usernames that suggest authority. They are not in RESERVED_SEGMENTS, because the
// redirect refuses those words, which could break an existing short link.
//
// Before reserving another word, here or in RESERVED_SEGMENTS, check the existing
// profiles for it: every save validates the username again, so its owner could no
// longer save anything, not even to make the profile private.
const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  "official", "security", "staff", "moderator", "system", "team", "root",
]);

const LENGTH_RULE = "Username must be 3 to 32 characters";
const CHARACTER_RULE =
  "Username may only use the letters a to z, digits and hyphens, and cannot start or end with a hyphen";

// Any letter case, stored lowercase, with the shape of a short code. ASCII is
// checked on the raw input, because lowercasing and trimming can turn other
// characters into ASCII or remove them (the Kelvin sign becomes "k").
const usernameSchema = z
  .string({ error: "Username must be text" })
  .regex(/^\p{ASCII}*$/u, { error: CHARACTER_RULE })
  .trim()
  .toLowerCase()
  .pipe(
    z
      .string()
      .min(3, { error: LENGTH_RULE, abort: true })
      .max(32, { error: LENGTH_RULE, abort: true })
      .regex(SHORT_CODE_PATTERN, { error: CHARACTER_RULE })
      .refine((name) => !RESERVED_SEGMENTS.has(name) && !RESERVED_USERNAMES.has(name), {
        error: "This username is reserved",
      }),
  );

// A username in an address: the rules for saving one, in any letter case. It is
// tested on the raw input, before lowercasing. Do not add flags: "u" would let "i"
// match the Kelvin sign as a "k", and "m" would let "$" match before a line break.
export const USERNAME_IN_ADDRESS = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/i;

// Only spaces count as empty. Anything else, such as a tab or a line break, goes on
// to the text rules, which refuse it.
const emptyToNull = (value: unknown) => (typeof value === "string" && /^ *$/.test(value) ? null : value);

// The user and profile a form was loaded from, exactly as GET /api/profile returned
// them. They are only compared, never saved, so the text rules don't apply here.
const basedOnSchema = z
  .object({
    userId: z.uuid(),
    profile: z
      .object({
        username: z.string(),
        displayName: z.string().nullable(),
        bio: z.string().nullable(),
        isPublic: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();

// Body of PUT /api/profile. Every field is required, because a save replaces the
// whole profile. .strict() refuses anything else, such as old usernames.
//
// basedOn stops an outdated form from undoing a newer save, which could make a
// private profile public again, and from saving into another user's account after
// a different login in the same browser.
export const saveProfileBody = z
  .object({
    username: usernameSchema,
    displayName: z.preprocess(emptyToNull, strictSingleLineText("Display name", 50).nullable()),
    bio: z.preprocess(emptyToNull, multiLineText("Bio", 300).nullable()),
    isPublic: z.boolean({ error: "isPublic must be true or false" }),
    basedOn: basedOnSchema,
  })
  .strict();

export type SaveProfileInput = z.infer<typeof saveProfileBody>;
