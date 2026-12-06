import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canonicalizeDomainSnapshot,
  dnsVerificationRecordForDomain,
  domainSnapshotsEqual,
} from '@/lib/auth/sso-config';

const {
  resolveTxtMock,
  headersMock,
  revalidatePathMock,
  requireSessionMock,
  requirePermissionMock,
  isPlatformAdminMock,
  mockState,
} = vi.hoisted(() => ({
  resolveTxtMock: vi.fn(),
  headersMock: vi.fn(async () => new Headers({ 'user-agent': 'vitest' })),
  revalidatePathMock: vi.fn(),
  requireSessionMock: vi.fn(async () => ({ user: { id: '11111111-1111-4111-8111-111111111111' } })),
  requirePermissionMock: vi.fn(async () => undefined),
  isPlatformAdminMock: vi.fn(async () => false),
  mockState: {
    row: {
      id: '22222222-2222-4222-8222-222222222222',
      tenantId: '33333333-3333-4333-8333-333333333333',
      providerId: 'attacker-idp',
      domain: 'attacker.example',
      allowedDomains: ['attacker.example'],
      domainVerified: false,
    },
    forUpdateCalled: false,
    updateCalls: 0,
    auditInsertCalls: 0,
  },
}));

vi.mock('node:dns/promises', () => ({
  default: { resolveTxt: resolveTxtMock },
  resolveTxt: resolveTxtMock,
}));

vi.mock('next/headers', () => ({
  headers: headersMock,
}));

vi.mock('next/cache', () => ({
  revalidatePath: revalidatePathMock,
}));

vi.mock('@/lib/auth/session', () => ({
  requireSession: requireSessionMock,
}));

vi.mock('@/lib/rbac/require', () => ({
  requirePermission: requirePermissionMock,
}));

vi.mock('@/lib/auth/platform', () => ({
  isPlatformAdmin: isPlatformAdminMock,
}));

vi.mock('@/lib/db/client', () => {
  const makeSelectChain = (inTx: boolean) => ({
    from: () => ({
      where: () => ({
        limit: async () => [{ ...mockState.row, allowedDomains: [...mockState.row.allowedDomains] }],
        for: (mode: string) => {
          if (inTx && mode === 'update') mockState.forUpdateCalled = true;
          return {
            limit: async () => [
              { ...mockState.row, allowedDomains: [...mockState.row.allowedDomains] },
            ],
          };
        },
      }),
    }),
  });

  const tx = {
    select: () => makeSelectChain(true),
    update: () => ({
      set: (values: { domainVerified?: boolean }) => ({
        where: () => ({
          returning: async () => {
            mockState.updateCalls += 1;
            if (typeof values.domainVerified === 'boolean') {
              mockState.row.domainVerified = values.domainVerified;
            }
            return [{ id: mockState.row.id }];
          },
        }),
      }),
    }),
    insert: () => ({
      values: async () => {
        mockState.auditInsertCalls += 1;
      },
    }),
  };

  return {
    db: {
      select: () => makeSelectChain(false),
      transaction: async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx),
    },
  };
});

import { verifySsoProviderDomain } from '@/app/actions/sso';

describe('SSO domain verification TOCTOU protection', () => {
  const tenantId = '33333333-3333-4333-8333-333333333333';
  const providerRowId = '22222222-2222-4222-8222-222222222222';

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.row = {
      id: providerRowId,
      tenantId,
      providerId: 'attacker-idp',
      domain: 'attacker.example',
      allowedDomains: ['attacker.example'],
      domainVerified: false,
    };
    mockState.forUpdateCalled = false;
    mockState.updateCalls = 0;
    mockState.auditInsertCalls = 0;
  });

  it('canonicalises and compares domain snapshots deterministically', () => {
    expect(
      domainSnapshotsEqual(
        { domain: 'Agency.Gov.AU', allowedDomains: ['sub.agency.gov.au', 'agency.gov.au'] },
        { domain: 'agency.gov.au', allowedDomains: ['AGENCY.GOV.AU', 'sub.agency.gov.au'] },
      ),
    ).toBe(true);

    expect(
      domainSnapshotsEqual(
        { domain: 'attacker.example', allowedDomains: ['attacker.example'] },
        { domain: 'attacker.example', allowedDomains: ['attacker.example', 'victim.example'] },
      ),
    ).toBe(false);

    expect(canonicalizeDomainSnapshot('Agency.Gov.AU', null)).toEqual({
      domain: 'agency.gov.au',
      allowedDomains: ['agency.gov.au'],
    });
  });

  it('rejects verification when allowedDomains is modified while DNS lookup is in flight', async () => {
    const expected = dnsVerificationRecordForDomain(tenantId, 'attacker.example');
    resolveTxtMock.mockImplementationOnce(async (host: string) => {
      expect(host).toBe(expected.host);
      // Simulate a concurrent saveSsoProvider adding an unverified victim domain
      // while the DNS TXT lookup for attacker.example is still in flight.
      mockState.row.allowedDomains = ['attacker.example', 'victim.example'];
      return [[expected.value]];
    });

    await expect(
      verifySsoProviderDomain({
        tenantId,
        id: providerRowId,
        method: 'dns',
      }),
    ).rejects.toThrow(/domains changed while verification was in progress/i);

    expect(mockState.forUpdateCalled).toBe(true);
    expect(mockState.row.domainVerified).toBe(false);
    expect(mockState.updateCalls).toBe(0);
    expect(mockState.auditInsertCalls).toBe(0);
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });

  it('marks domainVerified=true when the locked domain snapshot is unchanged', async () => {
    const expected = dnsVerificationRecordForDomain(tenantId, 'attacker.example');
    resolveTxtMock.mockResolvedValueOnce([[expected.value]]);

    const result = await verifySsoProviderDomain({
      tenantId,
      id: providerRowId,
      method: 'dns',
    });

    expect(result).toEqual({ ok: true, method: 'dns' });
    expect(mockState.forUpdateCalled).toBe(true);
    expect(mockState.row.domainVerified).toBe(true);
    expect(mockState.updateCalls).toBe(1);
    expect(mockState.auditInsertCalls).toBe(1);
    expect(revalidatePathMock).toHaveBeenCalledWith('/admin/sso');
  });
});
