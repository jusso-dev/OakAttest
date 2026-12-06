# Product Screenshots

Run the automated Playwright capture from the project root:

```bash
npm run screenshots:readme
```

The script expects the app to be reachable at `http://localhost:3000` (with
`ALLOW_PUBLIC_SIGNUP=true` for the disposable signup screen) unless
`OAKATTEST_BASE_URL` is set. It creates a disposable account, organisation,
client, Enterprise SSO provider, Cloud IRAP engagement, seeded tasks, and
findings, then captures 25 current product screens covering:

- Onboarding, tenant administration, framework packs & custom builder, and Enterprise SSO (SAML 2.0 & OIDC)
- Scope, React Flow boundary diagram, task board, overview, dashboard, findings, certification, Essential Eight, enterprise evidence guidance, assessment coverage, and ongoing compliance
- Six-stage ISM assurance lifecycle, continuous assurance connectors & evidence reuse, Client Trust Portal, security questionnaires, operational GRC, ISO 27001 / SOC 2 audit readiness, and Burl AI PDF evidence mapping
