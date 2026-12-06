export const dynamic = 'force-dynamic';

// Fast liveness probe for AWS ECS / ALB and Azure Container Apps / AKS.
// Intentionally does not hit external dependencies so transient DB failovers
// do not cause cascading container restarts.
export async function GET() {
  return Response.json(
    { status: 'alive' },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
