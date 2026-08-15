import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import { SYSTEM_ROLES, type MeResponse, type Tenant, type User } from '@ttms/shared';
import type { Config } from '../config.js';
import { forbidden, unauthenticated, validationFailed } from '../errors.js';
import { logger } from '../logger.js';
import type { RepoTx, Repositories } from '../repos/types.js';
import type { AccessService, Actor } from './access.service.js';

/**
 * Email + password auth: bcrypt at cost 12, a short-lived JWT access token and a
 * rotating refresh token held in an httpOnly cookie.
 *
 * The module is deliberately shaped so an OIDC/SAML provider can replace it without any
 * route handler changing: everything above depends on `verifyAccessToken` returning an
 * Actor, and on nothing else.
 */

export interface AccessTokenClaims {
  sub: string;
  /** The tenant. Resolved from the token only — never from a query parameter, header or body. */
  tid: string;
  email: string;
  name: string;
}

export interface IssuedTokens {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

interface RefreshRecord {
  tokenHash: string;
  userId: string;
  tenantId: string;
  familyId: string;
  expiresAt: number;
  revoked: boolean;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export class AuthService {
  /**
   * Refresh tokens live in memory in phase one. That is consistent with the deployment
   * the write queue already requires (a single long-running process); the Postgres
   * adapter moves them to the refresh_tokens table.
   */
  private readonly refreshTokens = new Map<string, RefreshRecord>();
  private readonly invites = new Map<string, { tenantId: string; userId: string; expiresAt: number }>();

  constructor(
    private readonly repos: Repositories,
    private readonly access: AccessService,
    private readonly config: Config,
  ) {}

  private get secret(): Uint8Array {
    return new TextEncoder().encode(this.config.jwtSecret);
  }

  hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, this.config.bcryptCost);
  }

  /**
   * Authenticates against every tenant that has this email. The same email in two
   * tenants is legal — separate user rows, disambiguated here.
   */
  async login(email: string, password: string, tenantId?: string) {
    const candidates = await this.repos.users.findAllByEmailAcrossTenants(email);
    const matches: { user: (typeof candidates)[number]; tenant: Tenant }[] = [];

    for (const candidate of candidates) {
      if (candidate.status === 'deactivated') continue;
      const ok = await bcrypt.compare(password, candidate.password_hash || '');
      if (!ok) continue;
      const tenant = await this.repos.tenants.findById(candidate.tenant_id);
      if (!tenant || tenant.status !== 'active') continue;
      matches.push({ user: candidate, tenant });
    }

    if (matches.length === 0) {
      // One message for both causes, so the response cannot enumerate accounts.
      throw unauthenticated('That email and password do not match an active account.');
    }

    if (!tenantId && matches.length > 1) {
      return {
        kind: 'choose_tenant' as const,
        tenantChoices: matches.map((m) => ({ id: m.tenant.id, name: m.tenant.name, slug: m.tenant.slug })),
      };
    }

    const chosen = tenantId ? matches.find((m) => m.tenant.id === tenantId) : matches[0];
    if (!chosen) throw unauthenticated('That email and password do not match an active account.');
    if (chosen.user.status === 'invited') {
      throw forbidden('This invitation has not been accepted yet. Use the link in your invitation email.');
    }

    const tokens = await this.issueTokens({
      userId: chosen.user.id,
      tenantId: chosen.tenant.id,
      email: chosen.user.email,
      displayName: chosen.user.display_name,
    });

    await this.repos.transaction('auth.login', (tx) =>
      this.repos.users.update(chosen.tenant.id, tx, chosen.user.id, { last_login_at: tx.now }),
    );

    return {
      kind: 'authenticated' as const,
      tokens,
      user: chosen.user,
      tenant: chosen.tenant,
    };
  }

  /**
   * Moves an authenticated session to another of the user's organisations (§8.1).
   *
   * No password is asked for again: the account in the target tenant is proven by the
   * same email that the current token already authenticated, which is exactly the rule
   * `/me` uses to decide which organisations to offer. The old refresh token is dropped
   * by the caller, so one browser holds one session.
   *
   * The tenant still never comes from the client: this returns a *new token* whose `tid`
   * claim the boundary will read, rather than accepting a tenant on the wire.
   */
  async switchTenant(actor: Actor, targetTenantId: string) {
    const current = await this.repos.users.findById(actor.tenantId, actor.userId);
    if (!current) throw unauthenticated('This account no longer exists.');
    if (targetTenantId === actor.tenantId) {
      throw validationFailed('You are already signed in to that organisation.');
    }

    const siblings = await this.repos.users.findAllByEmailAcrossTenants(current.email);
    const target = siblings.find((sibling) => sibling.tenant_id === targetTenantId);
    if (!target || target.status !== 'active') {
      // Same message for "no such tenant" and "no account there" — it must not enumerate.
      throw forbidden('You do not have an active account in that organisation.');
    }

    const tenant = await this.repos.tenants.findById(targetTenantId);
    if (!tenant || tenant.status !== 'active') {
      throw forbidden('You do not have an active account in that organisation.');
    }

    const tokens = await this.issueTokens({
      userId: target.id,
      tenantId: tenant.id,
      email: target.email,
      displayName: target.display_name,
    });

    logger.info({ user: actor.userId, from: actor.tenantId, to: tenant.id }, 'Tenant switched');
    return { tokens, tenant, user: target };
  }

  async issueTokens(input: {
    userId: string;
    tenantId: string;
    email: string;
    displayName: string;
    familyId?: string;
  }): Promise<IssuedTokens> {
    const claims: AccessTokenClaims = {
      sub: input.userId,
      tid: input.tenantId,
      email: input.email,
      name: input.displayName,
    };

    const accessToken = await new SignJWT({ ...claims })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setIssuer('ttms')
      .setSubject(input.userId)
      .setExpirationTime(`${this.config.accessTokenTtlSeconds}s`)
      .sign(this.secret);

    const refreshToken = randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + this.config.refreshTokenTtlSeconds * 1000;
    this.refreshTokens.set(hashToken(refreshToken), {
      tokenHash: hashToken(refreshToken),
      userId: input.userId,
      tenantId: input.tenantId,
      familyId: input.familyId ?? randomUUID(),
      expiresAt,
      revoked: false,
    });

    return {
      accessToken,
      expiresIn: this.config.accessTokenTtlSeconds,
      refreshToken,
      refreshExpiresAt: new Date(expiresAt),
    };
  }

  /** Rotation: each refresh invalidates its predecessor and reuse revokes the family. */
  async refresh(refreshToken: string): Promise<IssuedTokens> {
    const record = this.refreshTokens.get(hashToken(refreshToken));
    if (!record) throw unauthenticated('Your session has expired. Please sign in again.');

    if (record.revoked) {
      for (const [key, value] of this.refreshTokens) {
        if (value.familyId === record.familyId) this.refreshTokens.delete(key);
      }
      logger.security({ userId: record.userId, familyId: record.familyId }, 'Refresh token reuse detected');
      throw unauthenticated('Your session has expired. Please sign in again.');
    }

    if (record.expiresAt < Date.now()) {
      this.refreshTokens.delete(record.tokenHash);
      throw unauthenticated('Your session has expired. Please sign in again.');
    }

    const user = await this.repos.users.findById(record.tenantId, record.userId);
    if (!user || user.status !== 'active') {
      throw unauthenticated('This account is no longer active.');
    }

    record.revoked = true;
    return this.issueTokens({
      userId: user.id,
      tenantId: record.tenantId,
      email: user.email,
      displayName: user.display_name,
      familyId: record.familyId,
    });
  }

  logout(refreshToken: string | undefined): void {
    if (!refreshToken) return;
    this.refreshTokens.delete(hashToken(refreshToken));
  }

  /** Force sign-out from the admin screen: drops every refresh token for a user. */
  revokeAllForUser(userId: string): void {
    for (const [key, value] of this.refreshTokens) {
      if (value.userId === userId) this.refreshTokens.delete(key);
    }
  }

  async verifyAccessToken(token: string): Promise<Actor> {
    try {
      const { payload } = await jwtVerify(token, this.secret, { issuer: 'ttms' });
      const claims = payload as unknown as AccessTokenClaims;
      if (!claims.sub || !claims.tid) throw new Error('Malformed token');
      return {
        tenantId: claims.tid,
        userId: claims.sub,
        email: claims.email ?? '',
        displayName: claims.name ?? '',
      };
    } catch {
      throw unauthenticated('Your session has expired. Please sign in again.');
    }
  }

  // -------------------------------------------------------------------------
  // Invitations
  // -------------------------------------------------------------------------

  createInviteToken(tenantId: string, userId: string): string {
    const token = randomBytes(24).toString('base64url');
    this.invites.set(hashToken(token), {
      tenantId,
      userId,
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
    });
    return token;
  }

  async acceptInvite(token: string, password: string, displayName?: string): Promise<{ user: User; tenant: Tenant }> {
    const invite = this.invites.get(hashToken(token));
    if (!invite || invite.expiresAt < Date.now()) {
      throw validationFailed('That invitation link is no longer valid. Ask an administrator to resend it.');
    }
    if (password.length < 8) throw validationFailed('Choose a password of at least 8 characters');

    const hash = await this.hashPassword(password);
    const user = await this.repos.transaction('auth.accept-invite', (tx) =>
      this.repos.users.update(invite.tenantId, tx, invite.userId, {
        password_hash: hash,
        status: 'active',
        ...(displayName ? { display_name: displayName } : {}),
      }),
    );
    this.invites.delete(hashToken(token));

    const tenant = await this.repos.tenants.findById(invite.tenantId);
    if (!tenant) throw validationFailed('That organisation no longer exists');
    return { user, tenant };
  }

  // -------------------------------------------------------------------------
  // /me
  // -------------------------------------------------------------------------

  async me(actor: Actor): Promise<MeResponse> {
    const user = await this.repos.users.findById(actor.tenantId, actor.userId);
    if (!user) throw unauthenticated('This account no longer exists.');
    const tenant = await this.repos.tenants.findById(actor.tenantId);
    if (!tenant) throw unauthenticated('This organisation no longer exists.');

    const summary = await this.access.accessSummary(actor.tenantId, actor.userId);
    const siblings = await this.repos.users.findAllByEmailAcrossTenants(user.email);
    const tenants: MeResponse['tenants'] = [];
    for (const sibling of siblings) {
      if (sibling.status === 'deactivated') continue;
      const other = await this.repos.tenants.findById(sibling.tenant_id);
      if (other && other.status === 'active') {
        tenants.push({ id: other.id, name: other.name, slug: other.slug });
      }
    }

    return {
      user: {
        id: user.id,
        tenant_id: user.tenant_id,
        email: user.email,
        display_name: user.display_name,
        avatar_url: user.avatar_url,
        timezone: user.timezone,
        locale: user.locale,
      },
      tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, plan: tenant.plan },
      tenants,
      orgPermissions: [...summary.org.permissions],
      orgRoleKeys: [...summary.org.roleKeys],
      projects: summary.projects.map((p) => ({
        projectId: p.projectId,
        projectKey: p.projectKey,
        permissions: [...p.access.permissions],
        roleKeys: [...p.access.roleKeys],
      })),
    };
  }

  /** Seeds the five system roles for a tenant. They cannot be deleted, only copied. */
  async seedSystemRoles(tenantId: string, tx: RepoTx) {
    const created = [];
    for (const role of SYSTEM_ROLES) {
      created.push(
        await this.repos.roles.create(tenantId, tx, {
          key: role.key,
          name: role.name,
          description: role.description,
          is_system: true,
          permissions: role.permissions,
        }),
      );
    }
    return created;
  }
}

/** Constant-time comparison for anything secret that is compared by value. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
