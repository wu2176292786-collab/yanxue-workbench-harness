import type { AuthUser } from './auth/store.ts';
import type { TenantClaims } from './tenant/auth.ts';

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
    sessionToken: string | null;
    /** 已验签的租户凭据 claims；null = 未携带或租户模式关闭。 */
    tenant: TenantClaims | null;
  }
}
