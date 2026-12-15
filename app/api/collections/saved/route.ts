import { NextRequest, NextResponse } from 'next/server';
import { ok } from '@/lib/utils/api-response';
import { MAX_COLLECTION_METADATA_BYTES, findSavedCollectionIds } from '@/modules/collections';
import { withCollectionsHandler, parseWith, readJsonBody } from '@/modules/collections/handler';
import { savePayloadSchema } from '@/modules/collections/schemas';

function parsePayloadFromSearchParams(searchParams: URLSearchParams) {
  const threadId = searchParams.get('threadId') || undefined;
  const sessionId = searchParams.get('sessionId') || undefined;
  const messageId = searchParams.get('messageId') || undefined;
  const metadataRaw = searchParams.get('metadata');
  let metadata: unknown = undefined;
  if (metadataRaw) {
    if (metadataRaw.length > MAX_COLLECTION_METADATA_BYTES) return { threadId, sessionId, messageId, metadata: undefined };
    try {
      metadata = JSON.parse(metadataRaw);
    } catch {
      // ignore parse error — treat as no metadata
    }
  }
  return { threadId, sessionId, messageId, metadata };
}

export const GET = withCollectionsHandler(async (request: NextRequest, session) => {
  const payload = parseWith(savePayloadSchema, parsePayloadFromSearchParams(new URL(request.url).searchParams));
  const ids = await findSavedCollectionIds(payload, session.user.id);
  return NextResponse.json(ok(ids));
});

export const POST = withCollectionsHandler(async (request: NextRequest, session) => {
  const body = (await readJsonBody(request)) as Record<string, unknown>;
  const payload = parseWith(savePayloadSchema, {
    threadId: typeof body.threadId === 'string' ? body.threadId : undefined,
    sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
    messageId: typeof body.messageId === 'string' ? body.messageId : undefined,
    metadata: body.metadata,
  });
  const ids = await findSavedCollectionIds(payload, session.user.id);
  return NextResponse.json(ok(ids));
});
