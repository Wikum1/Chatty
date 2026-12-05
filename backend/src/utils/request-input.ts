import { z } from "zod";

export const entityId = z.number().int().positive().max(2147483647);
export const pathId = z.string().regex(/^\d{1,10}$/).transform(Number).pipe(entityId);
export const webUrl = z.string().trim().max(191).url().refine((value) => {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}, "Enter an HTTP or HTTPS URL");
