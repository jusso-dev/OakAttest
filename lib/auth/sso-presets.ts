export const SSO_PRESETS = [
  {
    id: 'entra-saml',
    label: 'Microsoft Entra ID (SAML 2.0)',
    protocol: 'saml' as const,
    groupClaim: 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups',
    guidance:
      'Create a non-gallery Enterprise Application in Microsoft Entra ID, paste the SP Entity ID and ACS URL below, then upload Entra ID Federation Metadata XML or copy Login URL + Base64 certificate.',
  },
  {
    id: 'entra-oidc',
    label: 'Microsoft Entra ID (OIDC)',
    protocol: 'oidc' as const,
    groupClaim: 'groups',
    issuerPlaceholder: 'https://login.microsoftonline.com/<tenant-id>/v2.0',
    discoveryPlaceholder:
      'https://login.microsoftonline.com/<tenant-id>/v2.0/.well-known/openid-configuration',
    guidance:
      'Register an App Registration in Microsoft Entra ID with the OIDC Callback URL below as a Web Redirect URI, enable ID tokens, and add optional groups/roles claims in Token Configuration.',
  },
  {
    id: 'aws-idc-saml',
    label: 'AWS IAM Identity Center (SAML 2.0)',
    protocol: 'saml' as const,
    groupClaim: 'groups',
    guidance:
      'Add a Custom SAML 2.0 Application in AWS IAM Identity Center, configure the SP Entity ID (Application SAML audience) and ACS URL, map Subject -> ${user:email}, and paste the IAM Identity Center SAML metadata XML.',
  },
  {
    id: 'okta-saml',
    label: 'Okta (SAML 2.0)',
    protocol: 'saml' as const,
    groupClaim: 'groups',
    guidance:
      'Create a SAML 2.0 App Integration in Okta with Single sign-on URL = ACS URL and Audience URI = SP Entity ID, configure attribute statements (email, name, groups), and paste the Okta Identity Provider metadata XML.',
  },
  {
    id: 'generic-oidc',
    label: 'Generic OIDC (Cognito / Keycloak / Ping)',
    protocol: 'oidc' as const,
    groupClaim: 'groups',
    issuerPlaceholder: 'https://idp.example.com',
    discoveryPlaceholder: 'https://idp.example.com/.well-known/openid-configuration',
    guidance:
      'Register a confidential OIDC client with Authorization Code + PKCE (S256) and configure the OIDC Callback URL below.',
  },
] as const;
