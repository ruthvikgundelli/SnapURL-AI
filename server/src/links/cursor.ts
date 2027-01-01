import { z } from "zod";

// List cursors: the (createdAt, id) of the last link on a page, as Base64URL
// JSON. Opaque to clients but not signed (M2): a forged cursor only moves the
// start of the caller's own list, because the query always filters by user.

export interface Cursor {
  createdAt: Date;
  id: string;
}

export class InvalidCursorError extends Error {
  constructor() {
    super("Invalid cursor");
    this.name = "InvalidCursorError";
  }
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

// Only the canonical form encodeCursor writes (Date#toISOString) is accepted,
// so a rolled-over date such as 30 February is refused, not read as 2 March.
const cursorJson = z.object({
  createdAt: z.iso
    .datetime({ precision: 3 })
    // Zod runs this even when the format check failed, so guard invalid dates.
    .refine((value) => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value),
  id: z.uuid(),
});

export function encodeCursor({ createdAt, id }: Cursor): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAt.toISOString(), id })).toString("base64url");
}

// Throws InvalidCursorError for anything we did not issue. The message never
// includes the cursor. Buffer ignores invalid Base64URL characters instead of
// failing, so the character set is checked first.
export function decodeCursor(raw: string): Cursor {
  if (!BASE64URL.test(raw)) throw new InvalidCursorError();
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new InvalidCursorError();
  }
  const parsed = cursorJson.safeParse(json);
  if (!parsed.success) throw new InvalidCursorError();
  return { createdAt: new Date(parsed.data.createdAt), id: parsed.data.id };
}
