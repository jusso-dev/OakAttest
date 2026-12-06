targetScope = 'resourceGroup'

@description('Short deployment prefix (lowercase letters and numbers).')
param namePrefix string = 'oakattest'

@description('Environment label (e.g. prod, irap).')
param environment string = 'prod'

@description('Azure region (Australian IRAP default: australiaeast).')
param location string = resourceGroup().location

@description('Canonical HTTPS origin for OakAttest (e.g. https://irap.customer.gov.au). Leave empty to use the Container App FQDN.')
param appOrigin string = ''

@description('Container image (recommended: mirrored into the customer Azure Container Registry).')
param containerImage string = 'ghcr.io/jusso-dev/oakattest:main'

@description('Deploy Container Apps Environment as internal-only (VNet / ExpressRoute / VPN / Private DNS). Recommended true for IRAP.')
param internalOnly bool = true

@description('Minimum number of web replicas.')
@minValue(1)
@maxValue(10)
param minReplicas int = 2

@description('Maximum number of web replicas.')
@minValue(1)
@maxValue(20)
param maxReplicas int = 6

@description('PostgreSQL administrator password (used ONLY by the migration job).')
@secure()
param dbAdminPassword string

@description('PostgreSQL least-privilege oakattest_app role password.')
@secure()
param dbAppPassword string

@description('Better Auth session/signing secret (minimum 32 random characters).')
@secure()
param betterAuthSecret string

@description('Cron route shared secret (minimum 32 random characters).')
@secure()
param cronSecret string

@description('PostgreSQL Flexible Server SKU name.')
param postgresSkuName string = 'Standard_D2ds_v4'

@description('Enable zone-redundant high availability on PostgreSQL Flexible Server.')
param postgresZoneRedundantHa bool = true

@description('Enable geo-redundant backups on PostgreSQL Flexible Server.')
param postgresGeoRedundantBackup bool = true

@description('Disable outbound internet calls (HIBP API and public GitHub ISM sync) for air-gapped VNets.')
param airGapped bool = false

@description('Enforce enterprise SSO-only sign-in (blocks password and magic-link auth).')
param ssoEnforceOnly bool = true

@description('Optional comma-separated break-glass administrator emails (audited on every login).')
param ssoBreakGlassEmails string = ''

@description('Pre-configure an enterprise SSO provider (Microsoft Entra ID SAML 2.0 or OIDC) at boot.')
param ssoBootstrapEnabled bool = false

@description('Provider ID slug for the bootstrapped SSO IdP.')
param ssoBootstrapProviderId string = 'entra-id'

@allowed(['saml', 'oidc'])
@description('Protocol for bootstrapped SSO provider.')
param ssoBootstrapProtocol string = 'saml'

@description('Display name shown on the sign-in screen.')
param ssoBootstrapDisplayName string = 'Microsoft Entra ID'

@description('Comma-separated allowed corporate email domains.')
param ssoBootstrapDomains string = ''

@description('Base64-encoded Microsoft Entra ID Federation Metadata XML (when ssoBootstrapProtocol=saml).')
@secure()
param ssoBootstrapSamlMetadataXmlBase64 string = ''

@description('OIDC Issuer URL (e.g. https://login.microsoftonline.com/<tenant-id>/v2.0) when ssoBootstrapProtocol=oidc.')
param ssoBootstrapOidcIssuer string = ''

@description('OIDC Client ID when ssoBootstrapProtocol=oidc.')
param ssoBootstrapOidcClientId string = ''

@description('OIDC Client Secret when ssoBootstrapProtocol=oidc.')
@secure()
param ssoBootstrapOidcClientSecret string = ''

@description('Allow Just-in-Time provisioning for domain-verified SSO users.')
param ssoBootstrapJitProvisioning bool = false

@allowed(['none', 'assessor_admin', 'tenant_owner'])
@description('Default tenant role for JIT users when no group rule matches.')
param ssoBootstrapDefaultRole string = 'none'

@description('SAML attribute or OIDC claim carrying Microsoft Entra ID security group IDs.')
param ssoBootstrapGroupClaim string = 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups'

@description('JSON object mapping Entra ID Security Group Object IDs to tenant_owner or assessor_admin.')
param ssoBootstrapGroupRoleMappingJson string = '{}'

@description('Trust Entra ID Conditional Access MFA to satisfy OakAttest MFA policy.')
param ssoBootstrapTrustIdpMfa bool = true

var suffix = uniqueString(resourceGroup().id, namePrefix, environment)
var prefix = '${namePrefix}-${environment}'
var storageAccountName = toLower(take('${replace(namePrefix, '-', '')}${replace(environment, '-', '')}${suffix}', 24))
var keyVaultName = toLower(take('kv-${prefix}-${suffix}', 24))
var postgresServerName = toLower(take('pg-${prefix}-${suffix}', 63))
var dbName = 'oakattest'
var evidenceContainerName = 'oakattest-evidence'

// Built-in Azure RBAC role definition IDs
var roleKeyVaultSecretsUser = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
var roleKeyVaultCryptoUser = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '12338af0-0e69-4776-bea7-57ae8d297424')
var roleStorageBlobDataContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
var roleStorageBlobDelegator = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'db58b8e5-c6ad-4a2a-8342-4190687cbf4a')

// ── Virtual Network & Private DNS ─────────────────────────────────────────────

resource vnet 'Microsoft.Network/virtualNetworks@2024-01-01' = {
  name: 'vnet-${prefix}'
  location: location
  properties: {
    addressSpace: {
      addressPrefixes: ['10.42.0.0/16']
    }
    subnets: [
      {
        name: 'snet-container-apps'
        properties: {
          addressPrefix: '10.42.0.0/23'
          delegations: [
            {
              name: 'Microsoft.App.environments'
              properties: {
                serviceName: 'Microsoft.App/environments'
              }
            }
          ]
        }
      }
      {
        name: 'snet-postgres'
        properties: {
          addressPrefix: '10.42.2.0/24'
          delegations: [
            {
              name: 'Microsoft.DBforPostgreSQL.flexibleServers'
              properties: {
                serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers'
              }
            }
          ]
        }
      }
    ]
  }
}

resource postgresPrivateDns 'Microsoft.Network/privateDnsZones@2024-06-01' = {
  name: 'privatelink.postgres.database.azure.com'
  location: 'global'
}

resource postgresPrivateDnsLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2024-06-01' = {
  parent: postgresPrivateDns
  name: 'link-${prefix}'
  location: 'global'
  properties: {
    virtualNetwork: {
      id: vnet.id
    }
    registrationEnabled: false
  }
}

// ── Separate User-Assigned Managed Identities (Web vs Migration) ──────────────

resource webIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-${prefix}-web'
  location: location
}

resource migrateIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-${prefix}-migrate'
  location: location
}

// ── Log Analytics Workspace (365-Day Retention, Sentinel-Ready) ───────────────

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'law-${prefix}'
  location: location
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 365
  }
}

// ── Azure Storage Account (Entra RBAC Only, Zero Shared Keys) ─────────────────

resource storageAccount 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: storageAccountName
  location: location
  sku: {
    name: 'Standard_GRS'
  }
  kind: 'StorageV2'
  properties: {
    accessTier: 'Hot'
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    defaultToOAuthAuthentication: true
    networkAcls: {
      bypass: 'AzureServices'
      defaultAction: 'Allow'
    }
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storageAccount
  name: 'default'
  properties: {
    isVersioningEnabled: true
    deleteRetentionPolicy: {
      enabled: true
      days: 35
    }
  }
}

resource evidenceContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: evidenceContainerName
  properties: {
    publicAccess: 'None'
  }
}

resource webStorageContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storageAccount.id, webIdentity.id, roleStorageBlobDataContributor)
  scope: storageAccount
  properties: {
    principalId: webIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleStorageBlobDataContributor
  }
}

resource webStorageDelegator 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storageAccount.id, webIdentity.id, roleStorageBlobDelegator)
  scope: storageAccount
  properties: {
    principalId: webIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleStorageBlobDelegator
  }
}

// ── Azure Database for PostgreSQL Flexible Server (Private VNet + TLS) ────────

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: postgresServerName
  location: location
  sku: {
    name: postgresSkuName
    tier: 'GeneralPurpose'
  }
  properties: {
    version: '16'
    administratorLogin: 'oakattest_admin'
    administratorLoginPassword: dbAdminPassword
    storage: {
      storageSizeGB: 64
      autoGrow: 'Enabled'
    }
    backup: {
      backupRetentionDays: 35
      geoRedundantBackup: postgresGeoRedundantBackup ? 'Enabled' : 'Disabled'
    }
    highAvailability: {
      mode: postgresZoneRedundantHa ? 'ZoneRedundant' : 'Disabled'
    }
    network: {
      delegatedSubnetResourceId: vnet.properties.subnets[1].id
      privateDnsZoneArmResourceId: postgresPrivateDns.id
    }
  }
  dependsOn: [postgresPrivateDnsLink]
}

resource postgresDb 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgres
  name: dbName
  properties: {
    charset: 'UTF8'
    collation: 'en_US.utf8'
  }
}

resource postgresRequireSsl 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: postgres
  name: 'require_secure_transport'
  properties: {
    value: 'on'
    source: 'user-override'
  }
}

// ── Azure Key Vault (RBAC + Purge Protection + Asymmetric Signing Key) ────────

resource keyVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: keyVaultName
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
  }
}

resource signingKey 'Microsoft.KeyVault/vaults/keys@2023-07-01' = {
  parent: keyVault
  name: 'oakattest-certification-signing'
  properties: {
    kty: 'RSA'
    keySize: 3072
    keyOps: ['sign', 'verify']
  }
}

resource secretAuth 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: keyVault
  name: 'better-auth-secret'
  properties: {
    value: betterAuthSecret
  }
}

resource secretCron 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: keyVault
  name: 'cron-secret'
  properties: {
    value: cronSecret
  }
}

resource secretDbUrl 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: keyVault
  name: 'database-url'
  properties: {
    value: 'postgresql://oakattest_app:${uriComponent(dbAppPassword)}@${postgres.properties.fullyQualifiedDomainName}:5432/${dbName}?sslmode=require'
  }
}

resource secretOidcClientSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: keyVault
  name: 'sso-oidc-client-secret'
  properties: {
    value: empty(ssoBootstrapOidcClientSecret) ? 'unused' : ssoBootstrapOidcClientSecret
  }
}

resource secretDbMigrationUrl 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: keyVault
  name: 'database-migration-url'
  properties: {
    value: 'postgresql://oakattest_admin:${uriComponent(dbAdminPassword)}@${postgres.properties.fullyQualifiedDomainName}:5432/${dbName}?sslmode=require'
  }
}

resource secretDbAppPassword 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: keyVault
  name: 'database-app-password'
  properties: {
    value: dbAppPassword
  }
}

// Least-privilege secret scoping: Web identity CANNOT read database-migration-url.
resource webSecretAuthRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(secretAuth.id, webIdentity.id, roleKeyVaultSecretsUser)
  scope: secretAuth
  properties: {
    principalId: webIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleKeyVaultSecretsUser
  }
}

resource webSecretCronRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(secretCron.id, webIdentity.id, roleKeyVaultSecretsUser)
  scope: secretCron
  properties: {
    principalId: webIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleKeyVaultSecretsUser
  }
}

resource webSecretDbUrlRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(secretDbUrl.id, webIdentity.id, roleKeyVaultSecretsUser)
  scope: secretDbUrl
  properties: {
    principalId: webIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleKeyVaultSecretsUser
  }
}

resource webSecretOidcRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(secretOidcClientSecret.id, webIdentity.id, roleKeyVaultSecretsUser)
  scope: secretOidcClientSecret
  properties: {
    principalId: webIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleKeyVaultSecretsUser
  }
}

resource webSigningKeyRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(signingKey.id, webIdentity.id, roleKeyVaultCryptoUser)
  scope: signingKey
  properties: {
    principalId: webIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleKeyVaultCryptoUser
  }
}

resource migrateSecretsRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(keyVault.id, migrateIdentity.id, roleKeyVaultSecretsUser)
  scope: keyVault
  properties: {
    principalId: migrateIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: roleKeyVaultSecretsUser
  }
}

// ── Azure Container Apps Environment, Migration Job, and Web App ──────────────

resource containerEnv 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-${prefix}'
  location: location
  properties: {
    vnetConfiguration: {
      infrastructureSubnetId: vnet.properties.subnets[0].id
      internal: internalOnly
    }
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalytics.properties.customerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
  }
}

resource migrateJob 'Microsoft.App/jobs@2024-03-01' = {
  name: 'job-${prefix}-migrate'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${migrateIdentity.id}': {}
    }
  }
  properties: {
    environmentId: containerEnv.id
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 600
      replicaRetryLimit: 1
      secrets: [
        {
          name: 'database-url'
          keyVaultUrl: secretDbUrl.properties.secretUri
          identity: migrateIdentity.id
        }
        {
          name: 'database-migration-url'
          keyVaultUrl: secretDbMigrationUrl.properties.secretUri
          identity: migrateIdentity.id
        }
        {
          name: 'database-app-password'
          keyVaultUrl: secretDbAppPassword.properties.secretUri
          identity: migrateIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'oakattest-migrate'
          image: containerImage
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'MIGRATION_ONLY', value: 'true' }
            { name: 'RUN_MIGRATIONS', value: 'true' }
            { name: 'DATABASE_SSL', value: 'require' }
            { name: 'DATABASE_URL', secretRef: 'database-url' }
            { name: 'DATABASE_MIGRATION_URL', secretRef: 'database-migration-url' }
            { name: 'DATABASE_APP_PASSWORD', secretRef: 'database-app-password' }
          ]
        }
      ]
    }
  }
  dependsOn: [migrateSecretsRole, postgresDb]
}

var effectiveOrigin = empty(appOrigin) ? 'https://ca-${prefix}-web.${containerEnv.properties.defaultDomain}' : appOrigin

resource webApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: 'ca-${prefix}-web'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${webIdentity.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: containerEnv.id
    configuration: {
      ingress: {
        external: !internalOnly
        targetPort: 3000
        transport: 'http'
        allowInsecure: false
      }
      secrets: [
        {
          name: 'better-auth-secret'
          keyVaultUrl: secretAuth.properties.secretUri
          identity: webIdentity.id
        }
        {
          name: 'cron-secret'
          keyVaultUrl: secretCron.properties.secretUri
          identity: webIdentity.id
        }
        {
          name: 'database-url'
          keyVaultUrl: secretDbUrl.properties.secretUri
          identity: webIdentity.id
        }
        {
          name: 'sso-oidc-client-secret'
          keyVaultUrl: secretOidcClientSecret.properties.secretUri
          identity: webIdentity.id
        }
      ]
    }
    template: {
      scale: {
        minReplicas: minReplicas
        maxReplicas: maxReplicas
      }
      containers: [
        {
          name: 'oakattest'
          image: containerImage
          resources: {
            cpu: json('1.0')
            memory: '2Gi'
          }
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'RUN_MIGRATIONS', value: 'false' }
            { name: 'AZURE_CLIENT_ID', value: webIdentity.properties.clientId }
            { name: 'BETTER_AUTH_URL', value: effectiveOrigin }
            { name: 'NEXT_PUBLIC_BETTER_AUTH_URL', value: effectiveOrigin }
            { name: 'ALLOW_PUBLIC_SIGNUP', value: 'false' }
            { name: 'DATABASE_SSL', value: 'require' }
            { name: 'STORAGE_PROVIDER', value: 'azure' }
            { name: 'AZURE_STORAGE_ACCOUNT_NAME', value: storageAccount.name }
            { name: 'AZURE_STORAGE_CONTAINER', value: evidenceContainerName }
            { name: 'CERTIFICATION_SIGNING_KEY_ID', value: signingKey.properties.keyUriWithVersion }
            { name: 'TRUSTED_PROXY_COUNT', value: '1' }
            { name: 'TRUST_CLOUDFLARE_HEADERS', value: 'false' }
            { name: 'AUDIT_LOG_STDOUT', value: 'true' }
            { name: 'AIR_GAPPED', value: string(airGapped) }
            { name: 'SSO_ENFORCE_ONLY', value: string(ssoEnforceOnly) }
            { name: 'SSO_BREAK_GLASS_EMAILS', value: ssoBreakGlassEmails }
            { name: 'SSO_BOOTSTRAP_ENABLED', value: string(ssoBootstrapEnabled) }
            { name: 'SSO_BOOTSTRAP_PROVIDER_ID', value: ssoBootstrapProviderId }
            { name: 'SSO_BOOTSTRAP_PROTOCOL', value: ssoBootstrapProtocol }
            { name: 'SSO_BOOTSTRAP_DISPLAY_NAME', value: ssoBootstrapDisplayName }
            { name: 'SSO_BOOTSTRAP_DOMAINS', value: ssoBootstrapDomains }
            { name: 'SSO_BOOTSTRAP_SAML_METADATA_XML_BASE64', value: ssoBootstrapSamlMetadataXmlBase64 }
            { name: 'SSO_BOOTSTRAP_OIDC_ISSUER', value: ssoBootstrapOidcIssuer }
            { name: 'SSO_BOOTSTRAP_OIDC_CLIENT_ID', value: ssoBootstrapOidcClientId }
            { name: 'SSO_BOOTSTRAP_JIT_PROVISIONING', value: string(ssoBootstrapJitProvisioning) }
            { name: 'SSO_BOOTSTRAP_DEFAULT_ROLE', value: ssoBootstrapDefaultRole }
            { name: 'SSO_BOOTSTRAP_GROUP_CLAIM', value: ssoBootstrapGroupClaim }
            { name: 'SSO_BOOTSTRAP_GROUP_ROLE_MAPPING', value: ssoBootstrapGroupRoleMappingJson }
            { name: 'SSO_BOOTSTRAP_TRUST_IDP_MFA', value: string(ssoBootstrapTrustIdpMfa) }
            { name: 'BETTER_AUTH_SECRET', secretRef: 'better-auth-secret' }
            { name: 'CRON_SECRET', secretRef: 'cron-secret' }
            { name: 'DATABASE_URL', secretRef: 'database-url' }
            { name: 'SSO_BOOTSTRAP_OIDC_CLIENT_SECRET', secretRef: 'sso-oidc-client-secret' }
          ]
          probes: [
            {
              type: 'Liveness'
              httpGet: {
                path: '/api/health/live'
                port: 3000
              }
              initialDelaySeconds: 20
              periodSeconds: 30
            }
            {
              type: 'Readiness'
              httpGet: {
                path: '/api/health'
                port: 3000
              }
              initialDelaySeconds: 15
              periodSeconds: 15
            }
          ]
        }
      ]
    }
  }
  dependsOn: [
    webSecretAuthRole
    webSecretCronRole
    webSecretDbUrlRole
    webSecretOidcRole
    webSigningKeyRole
    webStorageContributor
    webStorageDelegator
  ]
}

output appUrl string = effectiveOrigin
output containerAppFqdn string = webApp.properties.configuration.ingress.fqdn
output storageAccountName string = storageAccount.name
output evidenceContainer string = evidenceContainerName
output keyVaultName string = keyVault.name
output certificationSigningKeyUrl string = signingKey.properties.keyUriWithVersion
output migrationJobName string = migrateJob.name
output samlSpEntityId string = '${effectiveOrigin}/api/auth/sso/saml2/sp/metadata?providerId=${ssoBootstrapProviderId}'
output samlAcsUrl string = '${effectiveOrigin}/api/auth/sso/saml2/sp/acs/${ssoBootstrapProviderId}'
output samlSloUrl string = '${effectiveOrigin}/api/auth/sso/saml2/sp/slo/${ssoBootstrapProviderId}'
output oidcCallbackUrl string = '${effectiveOrigin}/api/auth/sso/callback/${ssoBootstrapProviderId}'
