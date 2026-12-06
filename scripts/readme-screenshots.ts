import 'dotenv/config';
import { chromium, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import crypto from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ssoProviders, users } from '@/db/schema/auth';
import { clients } from '@/db/schema/clients';
import { engagements } from '@/db/schema/engagements';
import { findings } from '@/db/schema/findings';
import { engagementTasks } from '@/db/schema/tasks';
import { tenantMembers, tenants } from '@/db/schema/tenants';
import { db } from '@/lib/db/client';

const baseUrl = process.env.OAKATTEST_BASE_URL ?? 'http://localhost:3000';
const outputDir = resolve(process.cwd(), 'docs/screenshots');
const runId = Date.now();

const persona = {
  name: 'Avery Lawson',
  email: `avery.lawson+readme-${runId}@example.test`,
  password: 'CorrectHorseBatteryStaple2026!',
  tenant: `Harbour Oak Assurance ${String(runId).slice(-4)}`,
  tenantAbn: '51 824 753 556',
  client: `Southern Cross Digital Health ${String(runId).slice(-4)}`,
  clientAbn: '53 004 085 616',
  clientContact: 'Morgan Reid',
  clientEmail: 'morgan.reid@example.test',
  engagementName: `Southern Cross Patient Portal IRAP ${String(runId).slice(-4)}`,
  reference: `IRAP-${String(runId).slice(-6)}`,
  systemName: 'Patient Portal Production',
};

async function screenshot(page: Page, name: string) {
  await page
    .addStyleTag({
      content: `
        nextjs-portal,
        [data-nextjs-toast],
        [data-nextjs-dialog-overlay],
        [data-nextjs-dev-tools-button],
        [data-nextjs-dev-tools-indicator] {
          display: none !important;
          visibility: hidden !important;
        }
      `,
    })
    .catch(() => undefined);
  await page.waitForTimeout(250);
  await page.screenshot({
    path: resolve(outputDir, `${name}.png`),
    fullPage: false,
    animations: 'disabled',
  });
}

async function installBurlScreenshotMock(page: Page) {
  let responseIndex = 0;
  await page.route('**/api/burl/chat/stream', async (route) => {
    responseIndex += 1;
    const body =
      responseIndex === 1
        ? `## Visible engagements\n\nYou can currently see one engagement in this tenant:\n\n| Engagement | Phase | Status | Framework revision |\n| --- | --- | --- | --- |\n| ${persona.engagementName} | Scoping | Draft | ISM 2025-03-01 |\n\nThis is the only engagement in the current OakAttest context. Select it before asking for detailed evidence or control mapping.`
        : `## Suggested evidence mapping\n\nBurl treated **entra-mfa-registration-export.pdf** as uploaded evidence for assessor review.\n\n| ISM control | Confidence | Why it may apply | Assessor check |\n| --- | --- | --- | --- |\n| ISM-0974 | High | Shows MFA registration state and default methods for users in scope. | Confirm export date, tenant ID, privileged-user coverage and exclusions. |\n| ISM-1546 | Medium | Supports user access management and privileged account sampling. | Check that admin accounts and break-glass accounts are included. |\n| ISM-1690 | Medium | Supports monitoring of authentication posture and conditional access coverage. | Validate report period and any excluded groups. |\n\n**Limitations:** this is a mapping suggestion only. The assessor still confirms scope, sample coverage, implementation and evidence quality before linking controls.`;

    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Burl-Attachment':
          responseIndex === 1
            ? ''
            : encodeURIComponent(
                JSON.stringify({
                  filename: 'entra-mfa-registration-export.pdf',
                  mimeType: 'application/pdf',
                  sizeBytes: 92000,
                  extractedCharacters: 1840,
                  truncated: false,
                }),
              ),
      },
      body,
    });
  });
}

async function goto(page: Page, path: string) {
  await page.goto(`${baseUrl}${path}`, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => undefined);
}

async function acceptTermsIfNeeded(page: Page) {
  if (!page.url().includes('/terms')) {
    await goto(page, '/dashboard');
  }
  if (!page.url().includes('/terms')) return false;
  await page.getByRole('checkbox').check();
  await screenshot(page, '02-data-handling-terms');
  await page.getByRole('button', { name: /acknowledge and continue/i }).click();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  return true;
}

async function signInIfNeeded(page: Page) {
  if (!page.url().includes('/signin') && !page.url().includes('/sign-in')) return false;
  await page.getByLabel('Work email').fill(persona.email);
  await page.getByLabel('Password').fill(persona.password);
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await page
    .waitForURL(/\/(dashboard|terms|onboarding|admin)/, { timeout: 10_000 })
    .catch(() => undefined);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  if (page.url().includes('/signin') || page.url().includes('/sign-in')) {
    await signInViaApi(page);
  }
  return true;
}

async function signInViaApi(page: Page) {
  let lastStatus = 0;
  let lastBody = '';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await page.waitForTimeout(2_500);
    const response = await page.context().request.post(`${baseUrl}/api/auth/sign-in/email`, {
      headers: {
        origin: baseUrl,
        referer: `${baseUrl}/sign-in`,
      },
      data: { email: persona.email, password: persona.password },
    });
    if (response.ok()) {
      await goto(page, '/dashboard');
      return;
    }
    lastStatus = response.status();
    lastBody = await response.text();
    if (lastStatus === 429) break;
  }
  throw new Error(`Unable to sign in disposable account: ${lastStatus} ${lastBody}`);
}

async function createOrganisationIfNeeded(page: Page) {
  if (!page.url().includes('/onboarding')) {
    await goto(page, '/dashboard');
  }
  if (!page.url().includes('/onboarding')) return false;
  await page.getByLabel('Firm name').fill(persona.tenant);
  await page.getByLabel('ABN (optional)').fill(persona.tenantAbn);
  await screenshot(page, '03-create-organisation');
  await page.getByRole('button', { name: /create tenant/i }).click();
  await page.waitForURL(/\/admin/, { timeout: 20_000 });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  return true;
}

function daysFromNow(days: number) {
  const date = new Date();
  date.setHours(9, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return date;
}

async function seedTenantClientAndSso(): Promise<{
  tenantId: string;
  ownerId: string;
  clientId: string;
}> {
  const [owner] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, persona.email))
    .limit(1);
  if (!owner) {
    throw new Error('Unable to locate disposable owner for screenshot seed');
  }

  let [tenant] = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.name, persona.tenant))
    .limit(1);

  if (!tenant) {
    const [membership] = await db
      .select({ id: tenantMembers.tenantId })
      .from(tenantMembers)
      .where(eq(tenantMembers.userId, owner.id))
      .limit(1);
    tenant = membership;
  }

  if (!tenant) {
    const [created] = await db
      .insert(tenants)
      .values({
        name: persona.tenant,
        slug: `harbour-oak-${String(runId).slice(-6)}`,
        abn: persona.tenantAbn,
      })
      .returning({ id: tenants.id });
    await db.insert(tenantMembers).values({
      tenantId: created.id,
      userId: owner.id,
      role: 'tenant_owner',
      joinedAt: new Date(),
    });
    tenant = created;
  }

  const [createdClient] = await db
    .insert(clients)
    .values({
      tenantId: tenant.id,
      name: persona.client,
      businessNumber: persona.clientAbn,
      primaryContactName: persona.clientContact,
      primaryContactEmail: persona.clientEmail,
      address: 'Level 14, 200 George St, Sydney NSW 2000',
    })
    .returning({ id: clients.id });

  await db.insert(ssoProviders).values({
    id: crypto.randomUUID(),
    providerId: `entra-customer-${String(runId).slice(-4)}`,
    tenantId: tenant.id,
    userId: owner.id,
    displayName: 'Microsoft Entra ID (Production)',
    protocol: 'saml',
    issuer: 'https://sts.windows.net/9f2a4c71-41e0-4d3b-8e4c-7741a82e0011/',
    domain: 'southerncross.health.gov.au',
    allowedDomains: ['southerncross.health.gov.au', 'clinical.southerncross.health.gov.au'],
    domainVerified: true,
    enabled: true,
    enforceSso: true,
    jitProvisioning: true,
    defaultRole: 'assessor_admin',
    groupClaim: 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups',
    groupRoleMapping: {
      '9c41a0e8-0f4c-4c32-8a42-f71e19b0a101': 'tenant_owner',
      '2e81b6f4-8d19-4a07-9b14-8041c2f7b202': 'assessor_admin',
    },
    trustIdpMfa: true,
    samlConfig: JSON.stringify({
      issuer: 'https://sts.windows.net/9f2a4c71-41e0-4d3b-8e4c-7741a82e0011/',
      entryPoint: 'https://login.microsoftonline.com/9f2a4c71-41e0-4d3b-8e4c-7741a82e0011/saml2',
      wantAssertionsSigned: true,
    }),
    certExpiresAt: daysFromNow(240),
  });

  return { tenantId: tenant.id, ownerId: owner.id, clientId: createdClient.id };
}

async function seedEngagementActivity(engagementId: string, tenantId: string, ownerId: string) {
  await db.insert(engagementTasks).values([
    {
      engagementId,
      tenantId,
      title: 'Confirm production boundary evidence',
      description:
        'Attach the final architecture diagram and validate inherited AWS controls before fieldwork.',
      status: 'in_progress',
      priority: 'high',
      ownerUserId: ownerId,
      dueAt: daysFromNow(0),
      createdBy: ownerId,
    },
    {
      engagementId,
      tenantId,
      title: 'Provide database backup retention evidence',
      description:
        'Client needs to upload backup policy, restore test records, and storage configuration screenshots.',
      status: 'todo',
      priority: 'critical',
      ownerUserId: ownerId,
      dueAt: daysFromNow(-2),
      createdBy: ownerId,
    },
    {
      engagementId,
      tenantId,
      title: 'Resolve vulnerability scan exception',
      description:
        'Assess whether the scanner exclusion is justified and document residual risk if accepted.',
      status: 'blocked',
      priority: 'medium',
      ownerUserId: ownerId,
      dueAt: daysFromNow(3),
      createdBy: ownerId,
    },
  ]);

  await db.insert(findings).values([
    {
      engagementId,
      tenantId,
      sequence: 1,
      code: 'FND-001',
      type: 'non_conformance',
      severity: 'high',
      title: 'Privileged bastion sessions lack centralised immutable session recording',
      description:
        'Administrative SSH/SSM sessions into the production EKS worker nodes are logged locally for 7 days rather than streamed to an immutable S3 Object Lock archive.',
      recommendation:
        'Enable AWS Systems Manager Session Manager streaming to an encrypted, Object Lock protected S3 bucket with 12-month retention.',
      status: 'open',
      reportedBy: ownerId,
    },
    {
      engagementId,
      tenantId,
      sequence: 2,
      code: 'FND-002',
      type: 'observation',
      severity: 'medium',
      title: 'Break-glass Entra ID accounts not covered by quarterly restore drill',
      description:
        'Emergency access accounts are excluded from Conditional Access as expected, but documented credential verification drills occurred 7 months ago.',
      recommendation:
        'Schedule quarterly break-glass audit reviews and alert on any sign-in via Microsoft Sentinel.',
      status: 'in_progress',
      reportedBy: ownerId,
    },
  ]);
}

async function main() {
  await mkdir(outputDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1020 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await installBurlScreenshotMock(page);

  await goto(page, '/sign-up');
  await page.getByLabel('Full name').fill(persona.name);
  await page.getByLabel('Work email').fill(persona.email);
  await page.getByLabel('Organisation name').fill(persona.tenant);
  await page.getByLabel('ABN (optional)').fill(persona.tenantAbn);
  await page.getByLabel('Password', { exact: true }).fill(persona.password);
  await page.getByLabel('Confirm password').fill(persona.password);
  await screenshot(page, '01-sign-up');
  await page.getByRole('button', { name: /create account/i }).click();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(1_500);
  await signInViaApi(page);
  await signInIfNeeded(page);
  await acceptTermsIfNeeded(page);
  await signInIfNeeded(page);
  await createOrganisationIfNeeded(page);

  const { tenantId, ownerId, clientId } = await seedTenantClientAndSso();

  await goto(page, '/admin');
  await screenshot(page, '04-tenant-admin');

  await goto(page, '/admin/frameworks');
  await screenshot(page, '05-ism-imports');

  await goto(page, '/admin/sso');
  await screenshot(page, '19-enterprise-sso');

  await goto(page, '/engagements/new');
  await page.getByLabel('Engagement name').fill(persona.engagementName);
  await page.getByLabel('Reference (optional)').fill(persona.reference);
  await page.getByLabel('Classification').selectOption('PROTECTED');
  await page.getByLabel('Assessment type').selectOption('cloud_irap');
  await page.getByLabel('Cloud provider').selectOption('aws');
  await page.getByLabel('Select client').selectOption(clientId);
  await page.getByLabel('System name').fill(persona.systemName);
  await page.getByLabel('Environment').fill('AWS ap-southeast-2 production');
  await page
    .getByLabel('Description')
    .fill(
      'Internet-facing patient portal hosted on AWS with managed PostgreSQL and KMS-encrypted object storage.',
    );
  await screenshot(page, '06-new-engagement');
  await page.getByRole('button', { name: /create engagement/i }).click();
  await page.waitForURL(/\/engagements\/[^/]+\/scope/, { timeout: 30_000 });

  const scopeUrl = page.url();
  const engagementId = new URL(scopeUrl).pathname.match(/\/engagements\/([^/]+)/)?.[1];
  if (!engagementId) throw new Error(`Unable to parse engagement id from ${scopeUrl}`);

  await seedEngagementActivity(engagementId, tenantId, ownerId);
  await page.reload();
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page
    .getByRole('button', { name: /collapse task summary/i })
    .click()
    .catch(() => undefined);

  await screenshot(page, '07-scope-boundary-applicability');

  await goto(page, `/engagements/${engagementId}/tasks`);
  await page
    .getByRole('heading', { name: 'Board view' })
    .evaluate((element) => element.scrollIntoView({ block: 'start' }))
    .catch(() => undefined);
  await screenshot(page, '08-task-board');

  await goto(page, `/engagements/${engagementId}/overview`);
  await page
    .getByRole('button', { name: /expand task summary/i })
    .click()
    .catch(() => undefined);
  await screenshot(page, '09-engagement-overview');

  await goto(page, '/dashboard');
  await screenshot(page, '10-dashboard');

  await goto(page, `/engagements/${engagementId}/findings`);
  await screenshot(page, '11-findings');

  await goto(page, `/engagements/${engagementId}/certification`);
  await screenshot(page, '12-certification');

  await goto(page, `/engagements/${engagementId}/essential-eight`);
  await screenshot(page, '13-essential-eight');

  await goto(page, `/engagements/${engagementId}/evidence`);
  await screenshot(page, '14-enterprise-evidence');

  await goto(page, `/engagements/${engagementId}/coverage`);
  await screenshot(page, '15-assessment-coverage');

  await goto(page, `/engagements/${engagementId}/assurance`);
  await screenshot(page, '20-assurance-lifecycle');

  await goto(page, `/engagements/${engagementId}/connectors`);
  await screenshot(page, '21-connectors-evidence-reuse');

  await goto(page, `/engagements/${engagementId}/trust`);
  await screenshot(page, '22-trust-portal');

  await goto(page, `/engagements/${engagementId}/questionnaires`);
  await screenshot(page, '23-questionnaires');

  await goto(page, `/engagements/${engagementId}/governance`);
  await screenshot(page, '24-operational-grc');

  await goto(page, `/engagements/${engagementId}/audit-readiness`);
  await screenshot(page, '25-audit-readiness');

  await db
    .update(engagements)
    .set({
      status: 'completed',
      phase: 'maintenance',
      certifiedAt: daysFromNow(-28),
    })
    .where(eq(engagements.id, engagementId));

  await goto(page, '/admin/compliance');
  await screenshot(page, '16-ongoing-compliance');

  await goto(page, '/burl');
  await page.getByLabel('Use context from').selectOption(engagementId);
  const burlInput = page.getByPlaceholder(/Ask about evidence/i);
  await burlInput.fill(
    'What engagements can I see in this tenant, and which one should I use for evidence mapping?',
  );
  await page.keyboard.press('Enter');
  await page.getByText('Visible engagements').waitFor({ timeout: 20_000 });
  await screenshot(page, '17-burl-engagement-questions');

  await burlInput.fill(
    'Map the indexed entra-mfa-registration-export.pdf evidence to likely ISM controls and show the assessor checks.',
  );
  await page.keyboard.press('Enter');
  await page.getByText('Suggested evidence mapping').waitFor({ timeout: 20_000 });
  await screenshot(page, '18-burl-pdf-evidence-mapping');

  await browser.close();
  console.log('Captured all 25 screenshots in docs/screenshots/');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
