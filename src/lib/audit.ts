import { Prisma } from "@prisma/client";
import type { SessionPayload } from "./auth";

type Db = Prisma.TransactionClient;

/** Record who changed what. Call inside the same transaction as the change. */
export async function logAudit(
  db: Db,
  session: SessionPayload,
  action: string,
  entity: string,
  entityId: string | null,
  summary: string,
  details?: Prisma.InputJsonValue
) {
  await db.auditLog.create({
    data: {
      userId: session.userId,
      userName: session.name,
      action,
      entity,
      entityId,
      summary,
      details,
    },
  });
}
