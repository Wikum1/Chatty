import { Prisma } from "@prisma/client";
import { ZodError } from "zod";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function asApiError(error: unknown) {
  if (error instanceof ApiError) return error;
  if (error instanceof ZodError) return new ApiError(400, "INVALID_INPUT", error.issues[0]?.message || "Invalid input");
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2025") return new ApiError(404, "NOT_FOUND", "Record not found");
    if (error.code === "P2002") return new ApiError(409, "CONFLICT", "Record already exists");
    if (error.code === "P2003") return new ApiError(400, "INVALID_REFERENCE", "Referenced record is unavailable");
    if (error.code === "P2034" || error.code === "P2010" && ["1205", "1213"].includes(String(error.meta?.code))) {
      return new ApiError(409, "RETRY_REQUEST", "The data changed. Please try again");
    }
  }
  const type = error && typeof error === "object" && "type" in error ? error.type : undefined;
  switch (type) {
    case "entity.too.large": return new ApiError(413, "PAYLOAD_TOO_LARGE", "Request is too large");
    case "entity.parse.failed": return new ApiError(400, "INVALID_JSON", "Invalid JSON");
    case "encoding.unsupported":
    case "charset.unsupported": return new ApiError(415, "UNSUPPORTED_ENCODING", "Unsupported request encoding");
  }
  // Request bodies, database error messages, and tokens must stay out of logs.
  console.error("Unexpected Chatty error", error instanceof Error ? error.name : typeof error);
  return new ApiError(500, "INTERNAL_ERROR", "Something went wrong");
}
