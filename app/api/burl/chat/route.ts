import { headers } from 'next/headers';
import { requireSession } from '@/lib/auth/session';
import { resolveActiveTenant } from '@/lib/auth/active-tenant';
import { recordAudit } from '@/lib/audit/log';
import { askBurl, burlProviderMetadata } from '@/lib/burl/provider';
import { buildBurlSystemPrompt } from '@/lib/burl/context';
import {
  auditMessageSummary,
  burlErrorResponse,
  latestUserMessage,
  parseBurlFormData,
} from '@/lib/burl/request';
import { evaluateBurlRequest } from '@/lib/burl/safety';
import type { BurlChatResponse } from '@/lib/burl/types';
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

      const response: BurlChatResponse = {
        reply: safety.response,
        modelId: 'local-guardrail',
        provider: provider.provider,
        attachment: attachment?.summary,
      };

      return Response.json(response, { headers: { 'Cache-Control': 'no-store' } });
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

    const reply = await askBurl({
      messages,
      system,
      context: {
        tenantId: activeTenant.tenantId,
        userId: session.user.id,
        engagementId,
      },
    });

    const hdrs = await headers();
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
        responseCharacters: reply.length,
        attachment: attachment?.summary,
      },
      message: `Burl chat: ${auditMessageSummary(userMessage)}`,
    });

    const response: BurlChatResponse = {
      reply,
      modelId: provider.modelId,
      provider: provider.provider,
      attachment: attachment?.summary,
    };

    return Response.json(response, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return burlErrorResponse(error);
  }
}
