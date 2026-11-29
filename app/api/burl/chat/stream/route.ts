import { headers } from 'next/headers';
import { requireSession } from '@/lib/auth/session';
import { resolveActiveTenant } from '@/lib/auth/active-tenant';
import { recordAudit } from '@/lib/audit/log';
import { burlProviderMetadata, streamBurl } from '@/lib/burl/provider';
import { buildBurlSystemPrompt } from '@/lib/burl/context';
import {
  auditMessageSummary,
  burlErrorResponse,
  latestUserMessage,
  parseBurlFormData,
} from '@/lib/burl/request';
import { evaluateBurlRequest } from '@/lib/burl/safety';
import type { BurlAttachmentSummary } from '@/lib/burl/types';
import { ACTIONS } from '@/lib/rbac/matrix';
import { assertTenantIpAllowed } from '@/lib/rbac/require';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const session = await requireSession();
    const activeTenant = await resolveActiveTenant(session.user.id);
    if (!activeTenant) {
      return Response.json(
        { error: 'No active tenant found.' },
        { status: 403, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    await assertTenantIpAllowed(ACTIONS.engagementView, activeTenant.tenantId);

    const formData = await request.formData();
    const { engagementId, messages, attachment } = await parseBurlFormData(formData);
    const userMessage = latestUserMessage(messages);
    const provider = burlProviderMetadata();
    const safety = evaluateBurlRequest({
      messages,
      hasEngagementContext: Boolean(engagementId),
      hasAttachment: Boolean(attachment),
    });

    if (!safety.allowed) {
      await recordAudit({
        tenantId: activeTenant.tenantId,
        engagementId: engagementId ?? null,
        actorUserId: session.user.id,
        action: 'burl.chat.blocked',
        resourceType: 'ai_assistant',
        resourceId: 'burl',
        afterJson: {
          reason: safety.reason,
          messageCount: messages.length,
          userMessage,
          userMessageCharacters: userMessage.length,
          attachment: attachment?.summary,
        },
        message: `Burl blocked: ${auditMessageSummary(userMessage)}`,
      });

      return streamTextResponse(safety.response, attachment?.summary);
    }

    const system = await buildBurlSystemPrompt({
      userId: session.user.id,
      tenantId: activeTenant.tenantId,
      tenantName: activeTenant.tenantName,
      engagementId,
      pdfText: attachment?.text,
      pdfFilename: attachment?.summary.filename,
      retrievalQuery: userMessage,
    });

    const hdrs = await headers();
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let fullText = '';
        let wordBuffer = '';

        try {
          for await (const chunk of streamBurl({
            messages,
            system,
            context: {
              tenantId: activeTenant.tenantId,
              userId: session.user.id,
              engagementId,
            },
          })) {
            if (request.signal.aborted) break;
            fullText += chunk;
            wordBuffer += chunk;
            const emit = takeCompleteWords(wordBuffer);
            wordBuffer = emit.remainder;
            if (emit.text) controller.enqueue(encoder.encode(emit.text));
          }

          if (!request.signal.aborted && wordBuffer) {
            controller.enqueue(encoder.encode(wordBuffer));
          }

          await recordAudit({
            tenantId: activeTenant.tenantId,
            engagementId: engagementId ?? null,
            actorUserId: session.user.id,
            actorUserAgent: hdrs.get('user-agent'),
            action: 'burl.chat',
            resourceType: 'ai_assistant',
            resourceId: 'burl',
            afterJson: {
              modelId: provider.modelId,
              provider: provider.provider,
              messageCount: messages.length,
              userMessage,
              userMessageCharacters: userMessage.length,
              responseCharacters: fullText.length,
              attachment: attachment?.summary,
            },
            message: `Burl chat: ${auditMessageSummary(userMessage)}`,
          });

          if (!request.signal.aborted) {
            controller.close();
          }
        } catch (error) {
          if (!request.signal.aborted) {
            controller.error(error);
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(attachment
          ? { 'X-Burl-Attachment': encodeURIComponent(JSON.stringify(attachment.summary)) }
          : {}),
      },
    });
  } catch (error) {
    return burlErrorResponse(error);
  }
}

function streamTextResponse(text: string, attachment?: BurlAttachmentSummary) {
  const encoder = new TextEncoder();
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(encoder.encode(text));
        }
        controller.close();
      },
    }),
    {
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(attachment ? { 'X-Burl-Attachment': encodeURIComponent(JSON.stringify(attachment)) } : {}),
      },
    },
  );
}

function takeCompleteWords(value: string) {
  let lastWhitespace = -1;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    if (/\s/.test(value[index])) {
      lastWhitespace = index;
      break;
    }
  }

  if (lastWhitespace < 0) return { text: '', remainder: value };

  return {
    text: value.slice(0, lastWhitespace + 1),
    remainder: value.slice(lastWhitespace + 1),
  };
}
