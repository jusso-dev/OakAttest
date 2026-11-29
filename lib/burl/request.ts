import { z } from 'zod';
import { AuthRequiredAtRouteError, SessionPolicyError } from '@/lib/auth/session';
import { AuthRequiredError, PermissionDeniedError } from '@/lib/rbac/require';
import { extractPdfText } from '@/lib/burl/pdf';
import type { BurlAttachmentSummary, BurlChatMessage } from '@/lib/burl/types';

export const burlChatSchema = z.object({
  engagementId: z.string().uuid().optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1).max(8000),
      }),
    )
    .min(1)
    .max(16),
});

export type ParsedBurlRequest = {
  engagementId?: string;
  messages: BurlChatMessage[];
  attachment?: {
    text: string;
    summary: BurlAttachmentSummary;
  };
};

export async function parseBurlFormData(formData: FormData): Promise<ParsedBurlRequest> {
  let rawMessages: unknown;
  try {
    rawMessages = JSON.parse(String(formData.get('messages') ?? '[]'));
  } catch {
    throw new Error('Messages payload must be valid JSON.');
  }

  const parsed = burlChatSchema.parse({
    engagementId: emptyToUndefined(formData.get('engagementId')),
    messages: rawMessages,
  });

  const file = formData.get('file');
  const attachment =
    file instanceof File && file.size > 0 ? await readBurlAttachment(file) : undefined;

  return {
    engagementId: parsed.engagementId,
    messages: parsed.messages,
    attachment,
  };
}

export async function readBurlAttachment(file: File): Promise<{
  text: string;
  summary: BurlAttachmentSummary;
}> {
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) {
    throw new Error('Burl currently accepts PDF evidence attachments only.');
  }

  const extracted = await extractPdfText(file);
  if (!extracted.text) {
    throw new Error('Burl could not extract readable text from that PDF.');
  }

  return {
    text: extracted.text,
    summary: {
      filename: file.name,
      mimeType: file.type || 'application/pdf',
      sizeBytes: file.size,
      extractedCharacters: extracted.extractedCharacters,
      truncated: extracted.truncated,
    },
  };
}

export function latestUserMessage(messages: BurlChatMessage[]) {
  return [...messages].reverse().find((message) => message.role === 'user')?.content.trim() ?? '';
}

export function auditMessageSummary(value: string) {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) return 'empty prompt';
  return normalized.length > 220 ? `${normalized.slice(0, 217)}...` : normalized;
}

export function burlErrorResponse(error: unknown): Response {
  if (error instanceof AuthRequiredAtRouteError || error instanceof AuthRequiredError) {
    return Response.json(
      { error: 'Authentication required.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (error instanceof PermissionDeniedError || error instanceof SessionPolicyError) {
    return Response.json(
      { error: error.message },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const message = error instanceof Error ? error.message : 'Burl could not answer right now.';
  const status = message.includes('access') ? 403 : 400;
  return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
}

function emptyToUndefined(value: FormDataEntryValue | null) {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return value;
}
